// SPDX-License-Identifier: GPL-3.0-or-later
/*
    This file is part of Immage, built on darktable,
    Copyright (C) 2026 the Immage authors.

    Immage is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    Immage is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with Immage.  If not, see <http://www.gnu.org/licenses/>.
*/

// the stitch is OpenCV's cv::detail pipeline, as its
// samples/cpp/stitching_detailed.cpp runs it, kept linear: features, the
// cameras and seams come from small 8-bit copies, and each frame's
// exposure, color and vignetting from small float ones, fitted as Hugin's
// photometric optimizer does (_photo); the full-size frames are corrected
// and warped as floats in linear. OpenCV's blender takes 16-bit integers only (blenders.cpp,
// CV_16SC3), so the warped frames go to it log-encoded with headroom and
// come back decoded

#include "pano.h"

#include <algorithm>
#include <climits>
#include <cmath>
#include <queue>
#include <random>
#include <vector>

#include <opencv2/core.hpp>
#include <opencv2/features2d.hpp>
#include <opencv2/imgproc.hpp>
#include <opencv2/stitching/detail/blenders.hpp>
#include <opencv2/stitching/detail/camera.hpp>
#include <opencv2/stitching/detail/exposure_compensate.hpp>
#include <opencv2/stitching/detail/matchers.hpp>
#include <opencv2/stitching/detail/motion_estimators.hpp>
#include <opencv2/stitching/detail/seam_finders.hpp>
#include <opencv2/stitching/detail/util.hpp>
#include <opencv2/stitching/detail/warpers.hpp>
#include <opencv2/stitching/warpers.hpp>

using namespace cv;
using namespace cv::detail;

struct pano_t
{
  std::vector<Mat> frames;  // CV_16FC3, linear
  std::vector<double> focals;  // each frame's focal length in its pixels, 0 if not known
  std::vector<double> tops;    // each frame's brightest value, where it clips
  double vmax = 1.0;        // the brightest value of any frame
};

// features are found at 2 MP: OpenCV's sample uses 0.6, which leaves a
// distant skyline a few pixels high. seams and gains need far less
static const double _WORK_PIXELS = 2e6, _SEAM_PIXELS = 1e5;
// the exposure and vignetting fit samples copies of a quarter megapixel
static const double _PHOTO_PIXELS = 2.5e5;
// past this the blend alone needs several GB (about 14 bytes a pixel)
static const double _MAX_CANVAS = 250e6;

// Leave one bit of headroom for OpenCV's signed 16-bit blend accumulators:
// dilated seam masks can give both frames weight in the same overlap.
static const double _A = 1024.0;
static const double _BLEND_CODE_MAX = 16383.0;

pano_t *pano_new(void)
{
  return new pano_t();
}

void pano_free(pano_t *p)
{
  delete p;
}

gboolean pano_add(pano_t *p, const float *rgba, const int width, const int height, const float scale[3],
                  const double focal, char **err)
{
  try
  {
    Mat in(height, width, CV_32FC4, (void *)rgba), rgb, half;
    cvtColor(in, rgb, COLOR_RGBA2RGB);
    multiply(rgb, Scalar(scale[0], scale[1], scale[2]), rgb);
    double lo, hi;
    minMaxLoc(rgb.reshape(1), &lo, &hi);
    p->vmax = std::max(p->vmax, hi);
    p->tops.push_back(hi);
    rgb.convertTo(half, CV_16F);
    p->frames.push_back(half);
    p->focals.push_back(focal);
    return TRUE;
  }
  catch(const std::exception &e)
  {
    *err = g_strdup_printf("cannot keep the frame: %s", e.what());
    return FALSE;
  }
}

static Mat _float(const Mat &half)
{
  Mat f;
  half.convertTo(f, CV_32F);
  return f;
}

// an 8-bit copy for the seams, gamma-encoded as a display would show it
static Mat _gamma8(const Mat &lin)
{
  Mat g, out;
  pow(max(lin, 0.0), 1.0 / 2.2, g);
  g.convertTo(out, CV_8U, 255.0);
  return out;
}

// an 8-bit copy for features, log-encoded, 14 stops below 2.0: an exposure
// difference between frames becomes an offset, which SIFT ignores, and a
// dark frame (a dawn sky's far end) keeps its detail
static Mat _log8(const Mat &lin)
{
  Mat t = max(lin, 0.0) + 1e-4, l, out;
  log(t, l);
  const double lo = std::log(2.0 / 16384.0), hi = std::log(2.0);
  l.convertTo(out, CV_8U, 255.0 / (hi - lo), -255.0 * lo / (hi - lo));
  return out;
}

// Log-encode a warped frame for OpenCV's MultiBandBlender, and extrapolate
// kept pixels (wm > 0) into discarded ones (wm == 0) from the nearest valid
// boundary block so rejected borders (e.g. a black film holder or bright light
// table) cannot bleed across the seam in the blender's coarse Laplacian bands.
static Mat _encode(const Mat &lin, const Mat &wm, const double vmax)
{
  const double scale = _BLEND_CODE_MAX / std::log(1.0 + _A * vmax);
  Mat t = min(max(lin, 0.0), vmax) * _A + 1.0, l, out;
  log(t, l);
  t.release();
  l *= scale;

  const Mat kept_mask = wm != 0;
  const int kept = countNonZero(kept_mask);
  if(kept > 0 && (size_t)kept < kept_mask.total() && l.cols >= 4 && l.rows >= 4)
  {
    l.setTo(Scalar::all(0.0), kept_mask == 0);
    const Size small(std::max(1, l.cols / 4), std::max(1, l.rows / 4));
    Mat w0, ls, ws;
    kept_mask.convertTo(w0, CV_32F, 1.0 / 255.0);
    resize(l, ls, small, 0, 0, INTER_AREA);
    resize(w0, ws, small, 0, 0, INTER_AREA);
    w0.release();

    Mat src(small, CV_8U, Scalar(255));
    int nvalid = 0;
    for(const float thresh : { 0.5f, 0.0f })
    {
      nvalid = 0;
      for(int y = 0; y < small.height; y++)
      {
        const float *wr = ws.ptr<float>(y);
        uchar *sr = src.ptr<uchar>(y);
        for(int x = 0; x < small.width; x++)
          if(wr[x] > thresh)
          {
            sr[x] = 0;
            nvalid++;
          }
      }
      if(nvalid > 0) break;
    }
    if(nvalid > 0 && nvalid < small.area())
    {
      Mat dist, labels;
      distanceTransform(src, dist, labels, DIST_L2, DIST_MASK_PRECISE, DIST_LABEL_PIXEL);
      int max_label = 0;
      for(int y = 0; y < small.height; y++)
      {
        const int *lr = labels.ptr<int>(y);
        for(int x = 0; x < small.width; x++) max_label = std::max(max_label, lr[x]);
      }
      std::vector<Vec3f> palette(max_label + 1, Vec3f(0.0f, 0.0f, 0.0f));
      for(int y = 0; y < small.height; y++)
      {
        const uchar *sr = src.ptr<uchar>(y);
        const int *lr = labels.ptr<int>(y);
        const float *wr = ws.ptr<float>(y);
        Vec3f *ir = ls.ptr<Vec3f>(y);
        for(int x = 0; x < small.width; x++)
          if(sr[x] == 0)
          {
            ir[x] *= (1.0f / wr[x]);
            const int id = lr[x];
            if(id >= 0 && id <= max_label) palette[id] = ir[x];
          }
      }
      for(int y = 0; y < small.height; y++)
      {
        const uchar *sr = src.ptr<uchar>(y);
        const int *lr = labels.ptr<int>(y);
        Vec3f *ir = ls.ptr<Vec3f>(y);
        for(int x = 0; x < small.width; x++)
          if(sr[x] != 0)
          {
            const int id = lr[x];
            if(id >= 0 && id <= max_label) ir[x] = palette[id];
          }
      }
      Mat up;
      resize(ls, up, l.size(), 0, 0, INTER_LINEAR);
      up.copyTo(l, wm == 0);
    }
  }
  l.convertTo(out, CV_16S);
  return out;
}

// Trim single-frame borders (such as a dark film holder or bright backlight
// edge) from each frame's seam mask before GraphCutSeamFinder runs. Otherwise
// COST_COLOR_GRAD is attracted to the sharp border cliff and places the seam
// directly on the border's soft penumbra. Only pixels covered by another frame
// are trimmed, so overall panorama coverage is never reduced.
static void _trim_border_mismatches(const std::vector<UMat> &warped8, const std::vector<Point> &scorners,
                                    std::vector<UMat> &masks)
{
  const int m = (int)warped8.size();
  std::vector<Mat> img(m), msk(m), trim(m);
  for(int i = 0; i < m; i++)
  {
    img[i] = warped8[i].getMat(ACCESS_READ);
    msk[i] = masks[i].getMat(ACCESS_READ).clone();
    trim[i] = Mat::zeros(msk[i].size(), CV_8U);
  }
  const int thresh = 28;
  for(int i = 0; i < m; i++)
  {
    const Rect ri(scorners[i], msk[i].size());
    const int radius = std::max(4, std::min(msk[i].cols, msk[i].rows) / 40);
    const Mat kernel = getStructuringElement(MORPH_ELLIPSE, Size(2 * radius + 1, 2 * radius + 1));
    for(int j = 0; j < m; j++)
    {
      if(i == j) continue;
      const Rect rj(scorners[j], msk[j].size());
      const Rect o = ri & rj;
      if(o.empty()) continue;
      Mat diff = Mat::zeros(o.size(), CV_8U);
      Mat visited = Mat::zeros(o.size(), CV_8U);
      std::queue<Point> q;
      const int dx[4] = { -1, 1, 0, 0 }, dy[4] = { 0, 0, -1, 1 };
      for(int y = 0; y < o.height; y++)
      {
        const int ay = o.y + y - scorners[i].y, by = o.y + y - scorners[j].y;
        const uchar *mi = msk[i].ptr<uchar>(ay), *mj = msk[j].ptr<uchar>(by);
        const Vec3b *ui = img[i].ptr<Vec3b>(ay), *uj = img[j].ptr<Vec3b>(by);
        uchar *dr = diff.ptr<uchar>(y);
        for(int x = 0; x < o.width; x++)
        {
          const int ax = o.x + x - scorners[i].x, bx = o.x + x - scorners[j].x;
          if(!mi[ax] || !mj[bx]) continue;
          const int d = std::max({ std::abs((int)ui[ax][0] - (int)uj[bx][0]),
                                   std::abs((int)ui[ax][1] - (int)uj[bx][1]),
                                   std::abs((int)ui[ax][2] - (int)uj[bx][2]) });
          if(d <= thresh) continue;
          dr[x] = 255;
          // Seed only where frame i's mask ends while frame j continues.
          bool on_edge = false;
          for(int k = 0; k < 4 && !on_edge; k++)
          {
            const int nax = ax + dx[k], nay = ay + dy[k];
            const int nbx = bx + dx[k], nby = by + dy[k];
            const bool i_in = nax >= 0 && nax < msk[i].cols && nay >= 0 && nay < msk[i].rows
                              && msk[i].at<uchar>(nay, nax) != 0;
            const bool j_in = nbx >= 0 && nbx < msk[j].cols && nby >= 0 && nby < msk[j].rows
                              && msk[j].at<uchar>(nby, nbx) != 0;
            if(!i_in && j_in) on_edge = true;
          }
          if(on_edge)
          {
            visited.at<uchar>(y, x) = 255;
            q.emplace(x, y);
          }
        }
      }
      if(q.empty()) continue;
      while(!q.empty())
      {
        const Point p = q.front();
        q.pop();
        for(int k = 0; k < 4; k++)
        {
          const int nx = p.x + dx[k], ny = p.y + dy[k];
          if(nx < 0 || nx >= o.width || ny < 0 || ny >= o.height) continue;
          if(visited.at<uchar>(ny, nx) || !diff.at<uchar>(ny, nx)) continue;
          visited.at<uchar>(ny, nx) = 255;
          q.emplace(nx, ny);
        }
      }
      Mat expanded;
      dilate(visited, expanded, kernel);
      for(int y = 0; y < o.height; y++)
      {
        const int ay = o.y + y - scorners[i].y, by = o.y + y - scorners[j].y;
        const uchar *er = expanded.ptr<uchar>(y);
        const uchar *mj = msk[j].ptr<uchar>(by);
        uchar *tr = trim[i].ptr<uchar>(ay);
        for(int x = 0; x < o.width; x++)
        {
          const int ax = o.x + x - scorners[i].x, bx = o.x + x - scorners[j].x;
          if(er[x] && mj[bx]) tr[ax] = 255;
        }
      }
    }
  }
  // Apply trims only where another frame still covers the pixel and the frame
  // retains enough area.
  for(int i = 0; i < m; i++)
  {
    const int orig = countNonZero(msk[i]);
    if(orig == 0 || countNonZero(trim[i]) == 0) continue;
    Mat next = msk[i].clone();
    for(int y = 0; y < next.rows; y++)
    {
      const uchar *tr = trim[i].ptr<uchar>(y);
      uchar *nr = next.ptr<uchar>(y);
      for(int x = 0; x < next.cols; x++)
      {
        if(!tr[x] || !nr[x]) continue;
        const int cx = scorners[i].x + x, cy = scorners[i].y + y;
        bool covered = false;
        for(int j = 0; j < m && !covered; j++)
        {
          if(i == j) continue;
          const int bx = cx - scorners[j].x, by = cy - scorners[j].y;
          if(bx >= 0 && bx < msk[j].cols && by >= 0 && by < msk[j].rows && msk[j].at<uchar>(by, bx))
            covered = true;
        }
        if(covered) nr[x] = 0;
      }
    }
    if(countNonZero(next) >= orig / 5)
    {
      msk[i] = next;
      next.copyTo(masks[i]);
    }
  }
}

// how far the cameras look, across and up, in radians: each one's view
// about the direction it faces
static void _span(const std::vector<CameraParams> &cams, const std::vector<Size> &sizes, double *across,
                  double *up)
{
  double l = 1e9, r = -1e9, b = 1e9, t = -1e9;
  for(size_t i = 0; i < cams.size(); i++)
  {
    Mat R;
    cams[i].R.convertTo(R, CV_64F);
    const double yaw = std::atan2(R.at<double>(0, 2), R.at<double>(2, 2));
    const double pitch = std::asin(std::clamp(-R.at<double>(1, 2), -1.0, 1.0));
    const double hw = std::atan(sizes[i].width / (2.0 * cams[i].focal));
    const double hh = std::atan(sizes[i].height / (2.0 * cams[i].focal));
    l = std::min(l, yaw - hw);
    r = std::max(r, yaw + hw);
    b = std::min(b, pitch - hh);
    t = std::max(t, pitch + hh);
  }
  *across = r - l;
  *up = t - b;
}

// a canvas past _MAX_CANVAS, or a frame warped wider or taller than the
// 32767 pixels OpenCV's remap takes. Rect's area() is an int, which a
// runaway canvas overflows
static bool _too_large(const Rect &dst, const std::vector<Size> &frames)
{
  if((double)dst.width * dst.height > _MAX_CANVAS) return true;
  for(const Size &s : frames)
    if(s.width >= SHRT_MAX || s.height >= SHRT_MAX) return true;
  return false;
}

static Ptr<WarperCreator> _warper(const pano_projection_t projection)
{
  if(projection == PANO_PERSPECTIVE) return makePtr<cv::PlaneWarper>();
  if(projection == PANO_CYLINDRICAL) return makePtr<cv::CylindricalWarper>();
  return makePtr<cv::SphericalWarper>();
}

// the largest rectangle of `mask` that is all set, by the rows' run
// heights (the largest rectangle in a histogram, one row at a time)
static Rect _inside(const Mat &mask)
{
  std::vector<int> run(mask.cols + 1, 0), stack;
  Rect best;
  for(int y = 0; y < mask.rows; y++)
  {
    const uchar *row = mask.ptr<uchar>(y);
    for(int x = 0; x < mask.cols; x++) run[x] = row[x] ? run[x] + 1 : 0;
    stack.clear();
    for(int x = 0; x <= mask.cols; x++)
    {
      while(!stack.empty() && run[stack.back()] >= run[x])
      {
        const int h = run[stack.back()];
        stack.pop_back();
        const int left = stack.empty() ? 0 : stack.back() + 1;
        if((x - left) * h > best.area()) best = Rect(left, y - h + 1, x - left, h);
      }
      stack.push_back(x);
    }
  }
  return best;
}

// the crop, found on a copy about 1000 pixels across, brought back inside
static Rect _auto_crop(const Mat &mask)
{
  const double s = std::max(1.0, mask.cols / 1000.0);
  Mat small, full;
  resize(mask, small, Size(std::max(1, (int)(mask.cols / s)), std::max(1, (int)(mask.rows / s))), 0, 0,
         INTER_AREA);
  full = small == 255;
  const Rect r = _inside(full);
  if(r.area() == 0) return Rect(0, 0, mask.cols, mask.rows);
  const int x0 = (int)std::ceil(r.x * s) + 1, y0 = (int)std::ceil(r.y * s) + 1;
  const int x1 = std::min(mask.cols, (int)std::floor((r.x + r.width) * s) - 1);
  const int y1 = std::min(mask.rows, (int)std::floor((r.y + r.height) * s) - 1);
  return x1 > x0 && y1 > y0 ? Rect(x0, y0, x1 - x0, y1 - y0) : Rect(0, 0, mask.cols, mask.rows);
}

// the frames' exposures and the lens's vignetting, fitted as Hugin's
// photometric optimizer fits them (PhotometricOptimizer.cpp, with the
// points PointSampler.cpp picks), for linear frames and so without its
// response curve: frame i shows the scene L as exp(e[i]) * V(r) * L, per
// channel, V(r) = 1 + v0 r^2 + v1 r^4 + v2 r^6 the vignetting all frames
// share, r from the frame's center, 1 at its corner. one gain a frame
// leaves each frame's corners darker than its middle, which a sky shows as
// a band at every overlap
struct _photo
{
  std::vector<Vec3d> e;  // empty: not fitted
  double v[3] = { 0.0, 0.0, 0.0 };
};

// a pair of points two frames show of the same part of the scene
struct _sample
{
  int i, j;
  float li[3], lj[3];  // the log values
  float ti, tj;        // r^2
};

// up to this many points an overlap, as Hugin's default of a few hundred
// an image pair, which is plenty for 3 gains a frame and 3 coefficients
static const int _PAIR_SAMPLES = 2000;

static inline double _vig(const double *v, const double t)
{
  return 1.0 + t * (v[0] + t * (v[1] + t * v[2]));
}

// r^2 from a frame's center, over its corner's, at each pixel
static inline double _r2(const int x, const int y, const double cx, const double cy, const double k)
{
  const double dx = x + 0.5 - cx, dy = y + 0.5 - cy;
  return (dx * dx + dy * dy) * k;
}

static Mat _radius2(const Size s)
{
  Mat t(s, CV_32F);
  const double cx = 0.5 * s.width, cy = 0.5 * s.height, k = 1.0 / (cx * cx + cy * cy);
  for(int y = 0; y < s.height; y++)
  {
    float *row = t.ptr<float>(y);
    for(int x = 0; x < s.width; x++) row[x] = (float)_r2(x, y, cx, cy, k);
  }
  return t;
}

// frame i, CV_32FC3 at any scale, divided by its exposure and vignetting
static void _correct(Mat &f, const _photo &ph, const int i)
{
  const Vec3d g(std::exp(-ph.e[i][0]), std::exp(-ph.e[i][1]), std::exp(-ph.e[i][2]));
  const double cx = 0.5 * f.cols, cy = 0.5 * f.rows, k = 1.0 / (cx * cx + cy * cy);
  parallel_for_(Range(0, f.rows), [&](const Range &rows) {
    for(int y = rows.start; y < rows.end; y++)
    {
      float *row = f.ptr<float>(y);
      for(int x = 0; x < f.cols; x++)
      {
        const double inv = 1.0 / _vig(ph.v, _r2(x, y, cx, cy, k));
        for(int c = 0; c < 3; c++) row[3 * x + c] = (float)(row[3 * x + c] * g[c] * inv);
      }
    }
  });
}

// the points of each overlap, as PointSampler picks them: inside both
// frames, every channel above the noise floor `lo` and below where either
// frame clips, and among the flattest third of the overlap, where a small
// misalignment changes no value. a fixed seed, so a merge repeats
static std::vector<_sample> _sample_pairs(const std::vector<Mat> &img, const std::vector<Mat> &r2,
                                          const std::vector<Mat> &mask, const std::vector<Point> &corners,
                                          const std::vector<double> &tops, const double lo)
{
  const int m = (int)img.size();
  std::vector<Mat> grad(m);
  for(int i = 0; i < m; i++)
  {
    Mat y, l, dx, dy;
    cv::transform(img[i], y, Matx13f(1.0f / 3, 1.0f / 3, 1.0f / 3));
    log(max(y, lo), l);
    Sobel(l, dx, CV_32F, 1, 0);
    Sobel(l, dy, CV_32F, 0, 1);
    magnitude(dx, dy, grad[i]);
  }
  std::mt19937 rng(1);
  std::vector<_sample> out;
  std::vector<std::pair<float, Point>> cand;
  for(int i = 0; i < m; i++)
    for(int j = i + 1; j < m; j++)
    {
      const Rect o = Rect(corners[i], img[i].size()) & Rect(corners[j], img[j].size());
      if(o.empty()) continue;
      const float hi_i = (float)(0.9 * tops[i]), hi_j = (float)(0.9 * tops[j]);
      cand.clear();
      for(int y = o.y; y < o.y + o.height; y++)
        for(int x = o.x; x < o.x + o.width; x++)
        {
          const Point a(x - corners[i].x, y - corners[i].y), b(x - corners[j].x, y - corners[j].y);
          if(!mask[i].at<uchar>(a) || !mask[j].at<uchar>(b)) continue;
          const Vec3f &u = img[i].at<Vec3f>(a), &w = img[j].at<Vec3f>(b);
          bool ok = true;
          for(int c = 0; c < 3 && ok; c++) ok = u[c] > lo && w[c] > lo && u[c] < hi_i && w[c] < hi_j;
          if(ok) cand.emplace_back(std::max(grad[i].at<float>(a), grad[j].at<float>(b)), Point(x, y));
        }
      if(cand.empty()) continue;
      const size_t flat = std::max<size_t>(1, cand.size() * 3 / 10);
      std::nth_element(cand.begin(), cand.begin() + (flat - 1), cand.end(),
                       [](const auto &p, const auto &q) { return p.first < q.first; });
      cand.resize(flat);
      std::shuffle(cand.begin(), cand.end(), rng);
      if(cand.size() > (size_t)_PAIR_SAMPLES) cand.resize(_PAIR_SAMPLES);
      for(const auto &pt : cand)
      {
        const Point a = pt.second - corners[i], b = pt.second - corners[j];
        const Vec3f &u = img[i].at<Vec3f>(a), &w = img[j].at<Vec3f>(b);
        _sample s;
        s.i = i;
        s.j = j;
        for(int c = 0; c < 3; c++)
        {
          s.li[c] = std::log(u[c]);
          s.lj[c] = std::log(w[c]);
        }
        s.ti = r2[i].at<float>(a);
        s.tj = r2[j].at<float>(b);
        out.push_back(s);
      }
    }
  return out;
}

// the fit, by Levenberg-Marquardt on a Huber loss of the log differences,
// as Hugin's: the middle frame keeps its exposure, the others' and the
// vignetting are pulled slightly towards none, since overlaps that sit at
// the same radius in both frames cannot tell vignetting from exposure
static bool _solve(const std::vector<_sample> &s, const int m, const bool vignetting, _photo *ph)
{
  const int ref = m / 2, ne = 3 * (m - 1), np = ne + (vignetting ? 3 : 0);
  const auto slot = [ref](const int k) { return k < ref ? k : k - 1; };
  const double sigma = 0.05, nres = 3.0 * s.size();
  const double mu_e = 1e-6 * nres, mu_v = 1e-3 * nres;
  const auto unpack = [&](const std::vector<double> &x, std::vector<Vec3d> &e, double *v) {
    e.assign(m, Vec3d::all(0.0));
    for(int k = 0; k < m; k++)
      if(k != ref)
        for(int c = 0; c < 3; c++) e[k][c] = x[3 * slot(k) + c];
    for(int q = 0; q < 3; q++) v[q] = vignetting ? x[ne + q] : 0.0;
  };
  const auto cost = [&](const std::vector<double> &x) {
    std::vector<Vec3d> e;
    double v[3];
    unpack(x, e, v);
    double sum = 0.0;
    for(const _sample &p : s)
    {
      const double vi = _vig(v, p.ti), vj = _vig(v, p.tj);
      if(vi < 0.05 || vj < 0.05) return HUGE_VAL;
      const double d = std::log(vj) - std::log(vi);
      for(int c = 0; c < 3; c++)
      {
        const double r = std::fabs(p.li[c] - e[p.i][c] - p.lj[c] + e[p.j][c] + d);
        sum += r <= sigma ? 0.5 * r * r : sigma * (r - 0.5 * sigma);
      }
    }
    for(int k = 0; k < np; k++) sum += 0.5 * (k < ne ? mu_e : mu_v) * x[k] * x[k];
    return sum;
  };

  std::vector<double> x(np, 0.0), trial(np);
  double now = cost(x), lambda = 1e-3;
  for(int it = 0; it < 50 && lambda < 1e10; it++)
  {
    std::vector<Vec3d> e;
    double v[3];
    unpack(x, e, v);
    Mat H = Mat::zeros(np, np, CV_64F), g = Mat::zeros(np, 1, CV_64F);
    double *hp = H.ptr<double>(), *gp = g.ptr<double>();
    for(const _sample &p : s)
    {
      const double vi = _vig(v, p.ti), vj = _vig(v, p.tj), d = std::log(vj) - std::log(vi);
      // the residual's derivatives: -1 by e[i], +1 by e[j], and by v[q]
      // t_j^(q+1) / V(t_j) - t_i^(q+1) / V(t_i)
      double dv[3];
      for(int q = 0; q < 3; q++) dv[q] = std::pow(p.tj, q + 1) / vj - std::pow(p.ti, q + 1) / vi;
      for(int c = 0; c < 3; c++)
      {
        const double r = p.li[c] - e[p.i][c] - p.lj[c] + e[p.j][c] + d;
        const double w = std::fabs(r) <= sigma ? 1.0 : sigma / std::fabs(r);
        int idx[5], n = 0;
        double jac[5];
        if(p.i != ref) idx[n] = 3 * slot(p.i) + c, jac[n++] = -1.0;
        if(p.j != ref) idx[n] = 3 * slot(p.j) + c, jac[n++] = 1.0;
        if(vignetting)
          for(int q = 0; q < 3; q++) idx[n] = ne + q, jac[n++] = dv[q];
        for(int a = 0; a < n; a++)
        {
          gp[idx[a]] += w * jac[a] * r;
          for(int b = 0; b < n; b++) hp[idx[a] * np + idx[b]] += w * jac[a] * jac[b];
        }
      }
    }
    for(int k = 0; k < np; k++)
    {
      const double mu = k < ne ? mu_e : mu_v;
      hp[k * np + k] += mu;
      gp[k] += mu * x[k];
    }
    bool better = false;
    while(!better && lambda < 1e10)
    {
      Mat D = H.clone(), step;
      for(int k = 0; k < np; k++) D.at<double>(k, k) *= 1.0 + lambda;
      if(!cv::solve(D, -g, step, DECOMP_CHOLESKY)) return false;
      for(int k = 0; k < np; k++) trial[k] = x[k] + step.at<double>(k);
      const double next = cost(trial);
      if(next < now)
      {
        better = true;
        const double gain = (now - next) / now;
        x = trial;
        now = next;
        lambda = std::max(1e-9, lambda * 0.1);
        if(gain < 1e-7) lambda = 1e10;
      }
      else
        lambda *= 10.0;
    }
  }
  unpack(x, ph->e, ph->v);
  return true;
}

// the correction of each frame, or FALSE where the samples cannot give one
// (overlaps of blown sky, or of night): too few, or a frame without any.
// a vignetting fit that brightens towards the corners or darkens them past
// any lens is dropped for exposures alone
static bool _fit(const std::vector<_sample> &s, const int m, _photo *ph)
{
  std::vector<int> seen(m, 0);
  for(const _sample &p : s) seen[p.i]++, seen[p.j]++;
  if(s.size() < 200 || *std::min_element(seen.begin(), seen.end()) < 20) return false;
  if(!_solve(s, m, true, ph)) return false;
  bool plausible = true;
  for(int k = 0; k <= 20 && plausible; k++)
  {
    const double t = k / 20.0, v = _vig(ph->v, t);
    plausible = v >= 0.3 && v <= 1.0 + 1e-3 && (k == 0 || v <= _vig(ph->v, (k - 1) / 20.0) + 1e-3);
  }
  if(!plausible && !_solve(s, m, false, ph)) return false;
  // the gains about their mean, so the panorama keeps the frames' average
  // brightness and color
  for(int c = 0; c < 3; c++)
  {
    double mean = 0.0;
    for(int i = 0; i < m; i++) mean += ph->e[i][c] / m;
    for(int i = 0; i < m; i++) ph->e[i][c] -= mean;
  }
  return true;
}

// a stage's step, as an exception once the caller stops the stitch
struct _stopped {};
static void _step(const pano_step_t step, void *data, const char *stage, const int done, const int total)
{
  if(step && !step(stage, done, total, data)) throw _stopped();
}

static float *_stitch(pano_t *p, pano_projection_t projection, const gboolean crop, const pano_step_t step,
                      void *data, int *width, int *height, int *used, Mat *coverage,
                      pano_projection_t *resolved, char **err)
{
  const int n = (int)p->frames.size();
  if(n < 2)
  {
    *err = g_strdup("a panorama needs two photos or more");
    return NULL;
  }
  try
  {
    double area = 0.0;
    for(const Mat &f : p->frames) area = std::max(area, (double)f.size().area());
    const double work_scale = std::min(1.0, std::sqrt(_WORK_PIXELS / area));
    const double seam_scale = std::min(1.0, std::sqrt(_SEAM_PIXELS / area));
    const double photo_scale = std::min(1.0, std::sqrt(_PHOTO_PIXELS / area));

    std::vector<ImageFeatures> features(n);
    std::vector<Mat> seamf(n), photof(n);
    std::vector<Size> work_sizes(n);
    // a low contrast threshold (OpenCV's is 0.04): a sky and its water
    // give few features otherwise
    Ptr<Feature2D> finder = SIFT::create(0, 3, 0.01);
    for(int i = 0; i < n; i++)
    {
      _step(step, data, "finding features", i, n);
      const Mat f = _float(p->frames[i]);
      Mat w;
      resize(f, w, Size(), work_scale, work_scale, INTER_AREA);
      computeImageFeatures(finder, _log8(w), features[i]);
      features[i].img_idx = i;
      work_sizes[i] = w.size();
      resize(f, seamf[i], Size(), seam_scale, seam_scale, INTER_AREA);
      resize(f, photof[i], Size(), photo_scale, photo_scale, INTER_AREA);
    }

    _step(step, data, "aligning", 0, 1);
    std::vector<MatchesInfo> pairwise;
    // OpenCV drops a pair above a confidence of 3 as "the same image"
    // (matchers.cpp), which loses the neighbors of a tripod's overlapping
    // frames, so the limit is lifted
    BestOf2NearestMatcher matcher(false, 0.3f, 6, 6, 1e9);
    matcher(features, pairwise);
    matcher.collectGarbage();
    std::vector<int> keep = leaveBiggestComponent(features, pairwise, 1.0f);
    if(keep.size() < 2)
    {
      *err = g_strdup("the photos do not overlap enough to be stitched");
      return NULL;
    }
    std::vector<Mat> frames, seams, photos;
    std::vector<Size> sizes;
    std::vector<double> lens, tops;
    for(const int k : keep)
    {
      frames.push_back(p->frames[k]);
      seams.push_back(seamf[k]);
      photos.push_back(photof[k]);
      tops.push_back(p->tops[k]);
      sizes.push_back(work_sizes[k]);
      lens.push_back(p->focals[k] * work_scale);
    }
    p->frames.clear();
    const int m = (int)frames.size();

    std::vector<CameraParams> cams;
    HomographyBasedEstimator estimator;
    if(!estimator(features, pairwise, cams))
    {
      *err = g_strdup("the photos could not be aligned");
      return NULL;
    }
    // the bundle adjustment starts from the lens's focal length: the
    // estimator finds one only from the rotation between the frames, and
    // without much of one (frames shot close together, or the same frame
    // twice) guesses, which the adjustment then cannot correct and the
    // panorama comes out warped and zoomed in
    const gboolean known = std::all_of(lens.begin(), lens.end(), [](const double f) { return f > 0.0; });
    for(int i = 0; i < (int)cams.size(); i++)
    {
      Mat R;
      cams[i].R.convertTo(R, CV_32F);
      cams[i].R = R;
      if(known) cams[i].focal = lens[i];
    }
    BundleAdjusterRay adjuster;
    adjuster.setConfThresh(1.0);
    if(!adjuster(features, pairwise, cams))
    {
      *err = g_strdup("the photos could not be aligned");
      return NULL;
    }
    std::vector<Mat> rmats;
    for(const CameraParams &c : cams) rmats.push_back(c.R.clone());
    waveCorrect(rmats, WAVE_CORRECT_HORIZ);
    // the correction levels the horizon by a few degrees. it finds the
    // horizon from how the cameras turn, so frames that hardly do leave it
    // free to tip the whole panorama on its side, a cylinder hundreds of
    // thousands of pixels tall: then the cameras stay as aligned
    double turned = 0.0;
    for(int i = 0; i < m; i++)
    {
      Mat d = rmats[i] * cams[i].R.t();
      d.convertTo(d, CV_64F);
      turned = std::max(turned, std::acos(std::clamp((trace(d)[0] - 1.0) / 2.0, -1.0, 1.0)));
    }
    if(turned <= 20.0 * CV_PI / 180.0)
      for(int i = 0; i < m; i++) cams[i].R = rmats[i];
    std::vector<double> focals;
    for(const CameraParams &c : cams) focals.push_back(c.focal);
    std::sort(focals.begin(), focals.end());
    const double warped_scale = m % 2 ? focals[m / 2] : (focals[m / 2 - 1] + focals[m / 2]) * 0.5;

    // Auto, as Lightroom's: Perspective while the view is narrow enough
    // for a flat plane, Cylindrical for a row, Spherical past that
    const gboolean automatic = projection == PANO_AUTO;
    if(automatic)
    {
      double across, up;
      _span(cams, sizes, &across, &up);
      const double deg = CV_PI / 180.0;
      projection = across <= 100 * deg && up <= 100 * deg ? PANO_PERSPECTIVE
                 : up <= 90 * deg                         ? PANO_CYLINDRICAL
                                                          : PANO_SPHERICAL;
    }

    // the full-size cameras and the canvas they make; a flat plane grows
    // without bound towards 180 degrees, so Auto falls back to Cylindrical
    const double compose_scale = 1.0 / work_scale;
    std::vector<CameraParams> full = cams;
    for(CameraParams &c : full)
    {
      c.focal *= compose_scale;
      c.ppx *= compose_scale;
      c.ppy *= compose_scale;
    }
    Ptr<RotationWarper> fw;
    std::vector<Point> corners(m);
    std::vector<Size> fsizes(m);
    Rect dst;
    for(int attempt = 0; attempt < 2; attempt++)
    {
      fw = _warper(projection)->create((float)(warped_scale * compose_scale));
      for(int i = 0; i < m; i++)
      {
        Mat K;
        full[i].K().convertTo(K, CV_32F);
        const Rect roi = fw->warpRoi(frames[i].size(), K, full[i].R);
        corners[i] = roi.tl();
        fsizes[i] = roi.size();
      }
      dst = resultRoi(corners, fsizes);
      if(!_too_large(dst, fsizes) || !automatic || projection != PANO_PERSPECTIVE) break;
      projection = PANO_CYLINDRICAL;
    }
    if(_too_large(dst, fsizes))
    {
      *err = g_strdup_printf("the panorama would be %d x %d pixels, too large to stitch%s", dst.width, dst.height,
                             projection == PANO_PERSPECTIVE ? "; try Cylindrical or Spherical" : "");
      return NULL;
    }

    // Preview keeps the input cameras and features, but warps onto a bounded
    // canvas. A lower warper scale changes output size without changing K.
    if(coverage)
    {
      const double scale = std::min(1.0, 1600.0 / std::max(dst.width, dst.height));
      fw = _warper(projection)->create((float)(warped_scale * compose_scale * scale));
      for(int i = 0; i < m; i++)
      {
        Mat K;
        full[i].K().convertTo(K, CV_32F);
        const Rect roi = fw->warpRoi(frames[i].size(), K, full[i].R);
        corners[i] = roi.tl();
        fsizes[i] = roi.size();
      }
      dst = resultRoi(corners, fsizes);
    }

    // the exposures and the vignetting, fitted on copies at the photometric
    // scale; then the seams, on corrected copies at the seam scale, so a cut
    // follows the scene rather than an exposure step
    _step(step, data, "finding seams", 0, 1);
    const auto scaled = [&](const int i, const double aspect) {
      Mat K;
      cams[i].K().convertTo(K, CV_32F);
      K.at<float>(0, 0) *= (float)aspect;
      K.at<float>(0, 2) *= (float)aspect;
      K.at<float>(1, 1) *= (float)aspect;
      K.at<float>(1, 2) *= (float)aspect;
      return K;
    };
    _photo ph;
    {
      const double aspect = photo_scale / work_scale;
      Ptr<RotationWarper> pw = _warper(projection)->create((float)(warped_scale * aspect));
      std::vector<Mat> img(m), r2(m), pm(m);
      std::vector<Point> pc(m);
      for(int i = 0; i < m; i++)
      {
        const Mat K = scaled(i, aspect);
        const Mat mask(photos[i].size(), CV_8U, Scalar::all(255));
        pc[i] = pw->warp(photos[i], K, cams[i].R, INTER_LINEAR, BORDER_REFLECT, img[i]);
        pw->warp(_radius2(photos[i].size()), K, cams[i].R, INTER_LINEAR, BORDER_REFLECT, r2[i]);
        pw->warp(mask, K, cams[i].R, INTER_NEAREST, BORDER_CONSTANT, pm[i]);
        // the edge's pixels are interpolated with the outside
        erode(pm[i], pm[i], Mat(), Point(-1, -1), 2);
      }
      photos.clear();
      const std::vector<_sample> samples = _sample_pairs(img, r2, pm, pc, tops, p->vmax / 1024.0);
      if(!_fit(samples, m, &ph)) ph = _photo();
    }

    const double seam_aspect = seam_scale / work_scale;
    Ptr<RotationWarper> sw = _warper(projection)->create((float)(warped_scale * seam_aspect));
    std::vector<Point> scorners(m);
    std::vector<UMat> warped8(m), masks(m), warpedf(m);
    const auto warp_seams = [&]() {
      for(int i = 0; i < m; i++)
      {
        const Mat K = scaled(i, seam_aspect);
        Mat sf = seams[i].clone();
        if(!ph.e.empty()) _correct(sf, ph, i);
        const Mat mask(sf.size(), CV_8U, Scalar::all(255));
        scorners[i] = sw->warp(_gamma8(sf), K, cams[i].R, INTER_LINEAR, BORDER_REFLECT, warped8[i]);
        sw->warp(mask, K, cams[i].R, INTER_NEAREST, BORDER_CONSTANT, masks[i]);
      }
    };
    warp_seams();
    if(ph.e.empty())
    {
      // too few samples to fit (the overlaps all sky blown out, or all
      // dark): one gain a frame, OpenCV's, of linear copies
      std::vector<UMat> linear8(m);
      for(int i = 0; i < m; i++)
      {
        Mat g, l;
        warped8[i].getMat(ACCESS_READ).convertTo(g, CV_32F, 1.0 / 255.0);
        pow(g, 2.2, l);
        l.convertTo(linear8[i], CV_8U, 255.0);
      }
      GainCompensator compensator(1);
      static_cast<ExposureCompensator &>(compensator).feed(scorners, linear8, masks);
      std::vector<Mat> gains;
      compensator.getMatGains(gains);
      ph.e.assign(m, Vec3d::all(0.0));
      for(int i = 0; i < m; i++) ph.e[i] = Vec3d::all(-std::log(std::max(1e-6, gains[i].at<double>(0, 0))));
      warp_seams();
    }
    _trim_border_mismatches(warped8, scorners, masks);
    for(int i = 0; i < m; i++) warped8[i].convertTo(warpedf[i], CV_32F);
    GraphCutSeamFinder(GraphCutSeamFinderBase::COST_COLOR_GRAD).find(warpedf, scorners, masks);
    warped8.clear();
    warpedf.clear();
    seams.clear();

    // the full-size frames, one at a time, into the blender
    const double vmax = p->vmax * 1.5;
    const float blend_width = std::sqrt((float)dst.area()) * 0.05f;
    MultiBandBlender blender(false, std::max(1, (int)std::ceil(std::log(blend_width) / std::log(2.0)) - 1));
    blender.prepare(dst);
    for(int i = 0; i < m; i++)
    {
      _step(step, data, "blending", i, m);
      Mat K, wf, wm, seam, dilated;
      full[i].K().convertTo(K, CV_32F);
      Mat f = _float(frames[i]);
      frames[i].release();
      _correct(f, ph, i);
      const Mat mask(f.size(), CV_8U, Scalar::all(255));
      fw->warp(f, K, full[i].R, INTER_LINEAR, BORDER_REFLECT, wf);
      fw->warp(mask, K, full[i].R, INTER_NEAREST, BORDER_CONSTANT, wm);
      dilate(masks[i], dilated, Mat());
      resize(dilated, seam, wm.size(), 0, 0, INTER_LINEAR_EXACT);
      wm = seam & wm;
      blender.feed(_encode(wf, wm, vmax), wm, corners[i]);
    }
    _step(step, data, "blending", m, m);
    Mat code, covered;
    blender.blend(code, covered);

    const Rect out = crop ? _auto_crop(covered) : Rect(0, 0, code.cols, code.rows);
    float *rgb = (float *)g_try_malloc((size_t)out.width * out.height * 3 * sizeof(float));
    if(!rgb)
    {
      *err = g_strdup_printf("not enough memory for a %d x %d panorama", out.width, out.height);
      return NULL;
    }
    const double k = std::log(1.0 + _A * vmax) / _BLEND_CODE_MAX;
    for(int y = 0; y < out.height; y++)
    {
      const short *c = code.ptr<short>(out.y + y) + 3 * out.x;
      const uchar *v = covered.ptr<uchar>(out.y + y) + out.x;
      float *o = rgb + (size_t)y * out.width * 3;
      for(int x = 0; x < out.width; x++)
        for(int ch = 0; ch < 3; ch++)
          o[3 * x + ch] = v[x] ? (float)std::max(0.0, (std::exp(c[3 * x + ch] * k) - 1.0) / _A) : 0.0f;
    }
    if(coverage) *coverage = covered;
    if(resolved) *resolved = projection;
    *width = out.width;
    *height = out.height;
    *used = m;
    return rgb;
  }
  catch(const _stopped &)
  {
    *err = g_strdup("stopped");
    return NULL;
  }
  catch(const std::exception &e)
  {
    *err = g_strdup_printf("stitching failed: %s", e.what());
    return NULL;
  }
}

float *pano_stitch(pano_t *p, pano_projection_t projection, const gboolean crop, const pano_step_t step,
                   void *data, int *width, int *height, int *used, char **err)
{
  return _stitch(p, projection, crop, step, data, width, height, used, nullptr, nullptr, err);
}

gboolean pano_preview(pano_t *p, pano_projection_t projection, const pano_step_t step, void *data,
                      pano_preview_t *result, char **err)
{
  Mat coverage;
  float *rgb = _stitch(p, projection, FALSE, step, data, &result->width, &result->height,
                       &result->used, &coverage, &result->projection, err);
  if(!rgb) return FALSE;
  const Rect crop = _auto_crop(coverage);
  result->crop[0] = crop.x;
  result->crop[1] = crop.y;
  result->crop[2] = crop.width;
  result->crop[3] = crop.height;
  result->rgba = (guchar *)g_try_malloc((size_t)result->width * result->height * 4);
  if(!result->rgba)
  {
    g_free(rgb);
    *err = g_strdup("not enough memory for the panorama preview");
    return FALSE;
  }
  // Linear Rec.2020 -> linear sRGB, followed by the sRGB transfer curve.
  // This is a geometry preview; no tone mapper or creative edit is applied.
  const double matrix[3][3] = {
    { 1.660491, -0.587641, -0.072850 },
    { -0.124550, 1.132900, -0.008349 },
    { -0.018151, -0.100579, 1.118730 },
  };
  for(int y = 0; y < result->height; y++)
    for(int x = 0; x < result->width; x++)
    {
      const size_t i = (size_t)y * result->width + x;
      for(int c = 0; c < 3; c++)
      {
        const double v = std::clamp(matrix[c][0] * rgb[3*i] + matrix[c][1] * rgb[3*i+1]
                                    + matrix[c][2] * rgb[3*i+2], 0.0, 1.0);
        const double encoded = v <= 0.0031308 ? 12.92 * v : 1.055 * std::pow(v, 1.0 / 2.4) - 0.055;
        result->rgba[4*i+c] = (guchar)std::lround(encoded * 255.0);
      }
      result->rgba[4*i+3] = coverage.at<uchar>(y, x) ? 255 : 0;
    }
  g_free(rgb);
  return TRUE;
}
