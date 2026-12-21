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

// Liquify paths and warps (`liquify_get`, `liquify_set`), converting between
// shown-image [0..1] coordinates and darktable's RAW sensor coordinates.

#include "engine.h"
#include <complex.h>
#include <math.h>
#include <stdlib.h>

#define _LIQUIFY_MAX_NODES 100

// Exact mirror of darktable/src/iop/liquify.c parameter types and layout.
typedef enum
{
  _LIQUIFY_LAYER_BACKGROUND = 0,
  _LIQUIFY_LAYER_RADIUS,
  _LIQUIFY_LAYER_HARDNESS1,
  _LIQUIFY_LAYER_HARDNESS2,
  _LIQUIFY_LAYER_WARPS,
  _LIQUIFY_LAYER_PATH,
  _LIQUIFY_LAYER_CTRLPOINT1_HANDLE,
  _LIQUIFY_LAYER_CTRLPOINT2_HANDLE,
  _LIQUIFY_LAYER_RADIUSPOINT_HANDLE,
  _LIQUIFY_LAYER_HARDNESSPOINT1_HANDLE,
  _LIQUIFY_LAYER_HARDNESSPOINT2_HANDLE,
  _LIQUIFY_LAYER_STRENGTHPOINT_HANDLE,
  _LIQUIFY_LAYER_CENTERPOINT,
  _LIQUIFY_LAYER_CTRLPOINT1,
  _LIQUIFY_LAYER_CTRLPOINT2,
  _LIQUIFY_LAYER_RADIUSPOINT,
  _LIQUIFY_LAYER_HARDNESSPOINT1,
  _LIQUIFY_LAYER_HARDNESSPOINT2,
  _LIQUIFY_LAYER_STRENGTHPOINT,
  _LIQUIFY_LAYER_LAST
} _liquify_layer_enum_t;

typedef enum
{
  _LIQUIFY_WARP_TYPE_LINEAR = 0,
  _LIQUIFY_WARP_TYPE_RADIAL_GROW,
  _LIQUIFY_WARP_TYPE_RADIAL_SHRINK,
  _LIQUIFY_WARP_TYPE_LAST
} _liquify_warp_type_enum_t;

typedef enum
{
  _LIQUIFY_NODE_TYPE_CUSP = 0,
  _LIQUIFY_NODE_TYPE_SMOOTH,
  _LIQUIFY_NODE_TYPE_SYMMETRICAL,
  _LIQUIFY_NODE_TYPE_AUTOSMOOTH,
  _LIQUIFY_NODE_TYPE_LAST
} _liquify_node_type_enum_t;

typedef enum
{
  _LIQUIFY_STATUS_NONE = 0,
  _LIQUIFY_STATUS_NEW = 1,
  _LIQUIFY_STATUS_INTERPOLATED = 2,
  _LIQUIFY_STATUS_PREVIEW = 4,
  _LIQUIFY_STATUS_LAST
} _liquify_status_enum_t;

typedef enum
{
  _LIQUIFY_PATH_INVALIDATED = 0,
  _LIQUIFY_PATH_MOVE_TO_V1,
  _LIQUIFY_PATH_LINE_TO_V1,
  _LIQUIFY_PATH_CURVE_TO_V1,
} _liquify_path_data_enum_t;

typedef struct
{
  _liquify_path_data_enum_t type;
  _liquify_node_type_enum_t node_type;
  _liquify_layer_enum_t selected;
  _liquify_layer_enum_t hovered;
  int8_t prev;
  int8_t idx;
  int8_t next;
} _liquify_path_header_t;

typedef struct
{
  float complex point;
  float complex strength;
  float complex radius;
  float control1;
  float control2;
  _liquify_warp_type_enum_t type;
  _liquify_status_enum_t status;
} _liquify_warp_t;

typedef struct
{
  float complex ctrl1;
  float complex ctrl2;
} _liquify_node_t;

typedef struct
{
  _liquify_path_header_t header;
  _liquify_warp_t warp;
  _liquify_node_t node;
} _liquify_path_data_t;

typedef struct
{
  _liquify_path_data_t nodes[_LIQUIFY_MAX_NODES];
} _liquify_params_t;

static dt_iop_module_t *_liquify_mod(const int priority, char **err)
{
  dt_iop_module_t *mod = session_module_at("liquify", priority, err);
  if(!mod) return NULL;
  if(!mod->params || mod->params_size != (int)sizeof(_liquify_params_t))
  {
    *err = g_strdup("unexpected liquify parameter layout");
    return NULL;
  }
  return mod;
}

static const _liquify_path_data_t *_node_prev(const _liquify_params_t *p,
                                              const _liquify_path_data_t *n)
{
  if(n->header.prev < 0 || n->header.prev >= _LIQUIFY_MAX_NODES) return NULL;
  return &p->nodes[n->header.prev];
}

static _liquify_path_data_t *_node_next(_liquify_params_t *p,
                                        const _liquify_path_data_t *n)
{
  if(n->header.next < 0 || n->header.next >= _LIQUIFY_MAX_NODES) return NULL;
  return &p->nodes[n->header.next];
}

static const _liquify_path_data_t *_node_next_const(const _liquify_params_t *p,
                                                    const _liquify_path_data_t *n)
{
  if(n->header.next < 0 || n->header.next >= _LIQUIFY_MAX_NODES) return NULL;
  return &p->nodes[n->header.next];
}

static int _path_length(const _liquify_params_t *p, const _liquify_path_data_t *n)
{
  int count = 1;
  while(n && count < _LIQUIFY_MAX_NODES)
  {
    const _liquify_path_data_t *nx = _node_next_const(p, n);
    if(!nx) break;
    count++;
    n = nx;
  }
  return count;
}

// Equivalent to smooth_path_linsys / smooth_paths_linsys in darktable/src/iop/liquify.c.
static void _smooth_path_linsys(size_t n,
                                const float complex *k,
                                float complex *c1,
                                float complex *c2,
                                const int *equation)
{
  --n;
  float *a = malloc(sizeof(float) * n);
  float *b = malloc(sizeof(float) * n);
  float *c = malloc(sizeof(float) * n);
  float complex *d = malloc(sizeof(float complex) * n);

  for(int i = 0; i < (int)n; i++)
  {
    switch(equation[i])
    {
    #define ABCD(A, B, C, D) { a[i] = (A); b[i] = (B); c[i] = (C); d[i] = (D); continue; }
      case 1: ABCD(0, 2, 1, k[i] + 2 * k[i + 1]); break;
      case 2: ABCD(1, 4, 1, 4 * k[i] + 2 * k[i + 1]); break;
      case 3: ABCD(2, 7, 0, 8 * k[i] + k[i + 1]); break;
      case 4: ABCD(0, 1, 0, c1[i]); break;
      case 5: ABCD(0, 1, 0, c1[i]); break;
      case 6: ABCD(1, 4, 0, 4 * k[i] + c2[i]); break;
      case 7: ABCD(0, 1, 0, c1[i]); break;
      case 8: ABCD(0, 3, 0, 2 * k[i] + k[i + 1]); break;
      case 9: ABCD(0, 2, 0, k[i] + c2[i]); break;
      default: ABCD(0, 1, 0, c1[i]); break;
    #undef ABCD
    }
  }

  for(int i = 1; i < (int)n; i++)
  {
    const float m = a[i] / b[i - 1];
    b[i] = b[i] - m * c[i - 1];
    d[i] = d[i] - m * d[i - 1];
  }

  c1[n - 1] = d[n - 1] / b[n - 1];
  for(int i = (int)n - 2; i >= 0; i--)
    c1[i] = (d[i] - c[i] * c1[i + 1]) / b[i];

  for(int i = 0; i < (int)n; i++)
  {
    switch(equation[i])
    {
      case 5:
      case 6:
      case 9:
        break;
      case 3:
      case 7:
      case 8:
        c2[i] = (c1[i] + k[i + 1]) / 2;
        break;
      default:
        c2[i] = 2 * k[i + 1] - c1[i + 1];
        break;
    }
  }

  free(a);
  free(b);
  free(c);
  free(d);
}

static void _smooth_paths_linsys(_liquify_params_t *params)
{
  for(int k = 0; k < _LIQUIFY_MAX_NODES; k++)
  {
    if(params->nodes[k].header.type == _LIQUIFY_PATH_INVALIDATED)
      break;

    if(params->nodes[k].header.prev != -1)
      continue;

    _liquify_path_data_t *node = &params->nodes[k];
    const size_t n = (size_t)_path_length(params, node);
    if(n < 2)
      continue;

    float complex *pt = calloc(n, sizeof(float complex));
    float complex *c1 = calloc(n, sizeof(float complex));
    float complex *c2 = calloc(n, sizeof(float complex));
    int *eqn = calloc(n, sizeof(int));
    size_t idx = 0;

    while(node && idx < n)
    {
      const _liquify_path_data_t *p = _node_prev(params, node);
      const _liquify_path_data_t *nx = _node_next(params, node);
      const _liquify_path_data_t *nn = nx ? _node_next(params, nx) : NULL;

      pt[idx] = node->warp.point;
      if(node->header.type == _LIQUIFY_PATH_CURVE_TO_V1 && idx > 0)
      {
        c1[idx - 1] = node->node.ctrl1;
        c2[idx - 1] = node->node.ctrl2;
      }

      const int autosmooth = node->header.node_type == _LIQUIFY_NODE_TYPE_AUTOSMOOTH;
      const int next_autosmooth = nx && nx->header.node_type == _LIQUIFY_NODE_TYPE_AUTOSMOOTH;
      const int firstseg = !p || node->header.type != _LIQUIFY_PATH_CURVE_TO_V1;
      const int lastseg = !nn || nn->header.type != _LIQUIFY_PATH_CURVE_TO_V1;
      const int lineseg = nx && nx->header.type == _LIQUIFY_PATH_LINE_TO_V1;

      if(lineseg) eqn[idx] = 5;
      else if(!autosmooth && !next_autosmooth) eqn[idx] = 5;
      else if(firstseg && lastseg && !autosmooth && next_autosmooth) eqn[idx] = 7;
      else if(firstseg && lastseg && autosmooth && next_autosmooth) eqn[idx] = 8;
      else if(firstseg && lastseg && autosmooth && !next_autosmooth) eqn[idx] = 9;
      else if(firstseg && autosmooth && !next_autosmooth) eqn[idx] = 5;
      else if(firstseg && autosmooth) eqn[idx] = 1;
      else if(lastseg && autosmooth && next_autosmooth) eqn[idx] = 3;
      else if(lastseg && !autosmooth && next_autosmooth) eqn[idx] = 7;
      else if(autosmooth && !next_autosmooth) eqn[idx] = 6;
      else if(!autosmooth && next_autosmooth) eqn[idx] = 4;
      else eqn[idx] = 2;

      ++idx;
      node = _node_next(params, node);
    }

    _smooth_path_linsys(n, pt, c1, c2, eqn);

    node = _node_next(params, &params->nodes[k]);
    idx = 0;
    while(node && idx + 1 < n)
    {
      if(node->header.type == _LIQUIFY_PATH_CURVE_TO_V1)
      {
        node->node.ctrl1 = c1[idx];
        node->node.ctrl2 = c2[idx];
      }
      ++idx;
      node = _node_next(params, node);
    }

    free(pt);
    free(c1);
    free(c2);
    free(eqn);
  }
}

static gboolean _pipe_geometry_ready(char **err)
{
  if(_s.pipe.iscale <= 0.0f || !isfinite(_s.pipe.iscale)
     || _s.pipe.processed_width <= 0 || _s.pipe.processed_height <= 0)
  {
    *err = g_strdup("pipe geometry is not ready");
    return FALSE;
  }
  return TRUE;
}

static const char *_type_name(const _liquify_path_data_enum_t t)
{
  switch(t)
  {
    case _LIQUIFY_PATH_MOVE_TO_V1: return "move";
    case _LIQUIFY_PATH_LINE_TO_V1: return "line";
    case _LIQUIFY_PATH_CURVE_TO_V1: return "curve";
    default: return NULL;
  }
}

static void _add_point_pair(JsonBuilder *b, const char *name, const double x, const double y)
{
  json_builder_set_member_name(b, name);
  json_builder_begin_array(b);
  json_builder_add_double_value(b, x);
  json_builder_add_double_value(b, y);
  json_builder_end_array(b);
}

static gboolean _liquify_write_json(const dt_iop_module_t *mod, JsonBuilder *b, char **err)
{
  if(!_pipe_geometry_ready(err)) return FALSE;
  const _liquify_params_t *p = (const _liquify_params_t *)mod->params;
  const float iscale = _s.pipe.iscale;
  const double pw = (double)_s.pipe.processed_width;
  const double ph = (double)_s.pipe.processed_height;

  // Collect paths and points in a single batch so distort transform runs once.
  int path_starts[_LIQUIFY_MAX_NODES];
  int path_counts[_LIQUIFY_MAX_NODES];
  const _liquify_path_data_t *ordered[_LIQUIFY_MAX_NODES];
  int n_paths = 0;
  int node_count = 0;
  int n_pts = 0;
  gboolean visited[_LIQUIFY_MAX_NODES] = { FALSE };

  for(int k = 0; k < _LIQUIFY_MAX_NODES; k++)
  {
    if(p->nodes[k].header.type == _LIQUIFY_PATH_INVALIDATED) break;
    if(p->nodes[k].header.prev != -1 || visited[k]) continue;

    path_starts[n_paths] = node_count;
    int count = 0;
    const _liquify_path_data_t *cur = &p->nodes[k];
    while(cur && node_count < _LIQUIFY_MAX_NODES)
    {
      const int idx = (int)(cur - p->nodes);
      if(idx < 0 || idx >= _LIQUIFY_MAX_NODES || visited[idx]) break;
      if(cur->header.type == _LIQUIFY_PATH_INVALIDATED) break;
      visited[idx] = TRUE;
      ordered[node_count++] = cur;
      count++;
      n_pts += (cur->header.type == _LIQUIFY_PATH_CURVE_TO_V1) ? 5 : 3;
      cur = _node_next_const(p, cur);
    }
    if(count > 0)
    {
      path_counts[n_paths] = count;
      n_paths++;
    }
  }

  float *buf = n_pts > 0 ? g_new(float, (size_t)n_pts * 2) : NULL;
  int bi = 0;
  for(int i = 0; i < node_count; i++)
  {
    const _liquify_path_data_t *d = ordered[i];
    const float px = crealf(d->warp.point) / iscale;
    const float py = cimagf(d->warp.point) / iscale;
    const float sx = crealf(d->warp.strength) / iscale;
    const float sy = cimagf(d->warp.strength) / iscale;
    const float rx = crealf(d->warp.radius) / iscale;
    const float ry = cimagf(d->warp.radius) / iscale;
    if(!isfinite(px) || !isfinite(py) || !isfinite(sx) || !isfinite(sy)
       || !isfinite(rx) || !isfinite(ry))
    {
      g_free(buf);
      *err = g_strdup("non-finite liquify coordinate");
      return FALSE;
    }
    buf[bi++] = px;
    buf[bi++] = py;
    buf[bi++] = sx;
    buf[bi++] = sy;
    buf[bi++] = rx;
    buf[bi++] = ry;
    if(d->header.type == _LIQUIFY_PATH_CURVE_TO_V1)
    {
      const float c1x = crealf(d->node.ctrl1) / iscale;
      const float c1y = cimagf(d->node.ctrl1) / iscale;
      const float c2x = crealf(d->node.ctrl2) / iscale;
      const float c2y = cimagf(d->node.ctrl2) / iscale;
      if(!isfinite(c1x) || !isfinite(c1y) || !isfinite(c2x) || !isfinite(c2y))
      {
        g_free(buf);
        *err = g_strdup("non-finite liquify coordinate");
        return FALSE;
      }
      buf[bi++] = c1x;
      buf[bi++] = c1y;
      buf[bi++] = c2x;
      buf[bi++] = c2y;
    }
  }

  // Transform around mod->iop_order (excluding liquify itself) so handle positions
  // match the geometry without feedback from the module's own warp.
  if(n_pts > 0)
  {
    const gboolean ok1 = dt_dev_distort_transform_plus(&_s.dev, &_s.pipe, mod->iop_order,
                                                       DT_DEV_TRANSFORM_DIR_BACK_EXCL, buf, (size_t)n_pts);
    const gboolean ok2 = ok1 && dt_dev_distort_transform_plus(&_s.dev, &_s.pipe, mod->iop_order,
                                                              DT_DEV_TRANSFORM_DIR_FORW_EXCL, buf, (size_t)n_pts);
    if(!ok2)
    {
      g_free(buf);
      *err = g_strdup("failed to transform liquify coordinates");
      return FALSE;
    }
    for(int i = 0; i < n_pts * 2; i++)
    {
      if(!isfinite(buf[i]))
      {
        g_free(buf);
        *err = g_strdup("non-finite transformed liquify coordinate");
        return FALSE;
      }
    }
  }

  engine_add_int(b, "priority", mod->multi_priority);
  engine_add_bool(b, "enabled", mod->enabled);
  engine_add_int(b, "max_nodes", _LIQUIFY_MAX_NODES);
  engine_add_int(b, "node_count", node_count);
  json_builder_set_member_name(b, "paths");
  json_builder_begin_array(b);

  bi = 0;
  for(int p_idx = 0; p_idx < n_paths; p_idx++)
  {
    json_builder_begin_array(b);
    const int start = path_starts[p_idx];
    const int count = path_counts[p_idx];
    for(int j = 0; j < count; j++)
    {
      const _liquify_path_data_t *d = ordered[start + j];
      const char *tname = _type_name(d->header.type);
      const double px = (double)buf[bi++] / pw;
      const double py = (double)buf[bi++] / ph;
      const double sx = (double)buf[bi++] / pw;
      const double sy = (double)buf[bi++] / ph;
      const double rx = (double)buf[bi++] / pw;
      const double ry = (double)buf[bi++] / ph;
      double c1x = 0.0, c1y = 0.0, c2x = 0.0, c2y = 0.0;
      if(d->header.type == _LIQUIFY_PATH_CURVE_TO_V1)
      {
        c1x = (double)buf[bi++] / pw;
        c1y = (double)buf[bi++] / ph;
        c2x = (double)buf[bi++] / pw;
        c2y = (double)buf[bi++] / ph;
      }
      const int node_type = CLAMP((int)d->header.node_type, 0, _LIQUIFY_NODE_TYPE_LAST - 1);
      const int warp_type = CLAMP((int)d->warp.type, 0, _LIQUIFY_WARP_TYPE_LAST - 1);
      const double control1 = isfinite(d->warp.control1) ? CLAMP((double)d->warp.control1, 0.0, 1.0) : 0.5;
      const double control2 = isfinite(d->warp.control2) ? CLAMP((double)d->warp.control2, 0.0, 1.0) : 0.75;

      json_builder_begin_object(b);
      engine_add_string(b, "type", tname ? tname : "move");
      engine_add_int(b, "node_type", node_type);
      _add_point_pair(b, "point", px, py);
      _add_point_pair(b, "strength", sx, sy);
      _add_point_pair(b, "radius", rx, ry);
      _add_point_pair(b, "ctrl1", c1x, c1y);
      _add_point_pair(b, "ctrl2", c2x, c2y);
      engine_add_double(b, "control1", control1);
      engine_add_double(b, "control2", control2);
      engine_add_int(b, "warp_type", warp_type);
      json_builder_end_object(b);
    }
    json_builder_end_array(b);
  }

  json_builder_end_array(b);
  g_free(buf);
  return TRUE;
}

static gboolean _read_point_pair(JsonObject *o, const char *name, double *ox, double *oy, char **err)
{
  JsonNode *n = json_object_get_member(o, name);
  if(!n || !JSON_NODE_HOLDS_ARRAY(n))
  {
    *err = g_strdup_printf("liquify node '%s' must be a [x, y] array", name);
    return FALSE;
  }
  JsonArray *arr = json_node_get_array(n);
  if(json_array_get_length(arr) != 2)
  {
    *err = g_strdup_printf("liquify node '%s' must have 2 coordinates", name);
    return FALSE;
  }
  for(guint i = 0; i < 2; i++)
  {
    JsonNode *el = json_array_get_element(arr, i);
    if(!el || !JSON_NODE_HOLDS_VALUE(el))
    {
      *err = g_strdup_printf("liquify node '%s' coordinates must be numbers", name);
      return FALSE;
    }
    const GType vt = json_node_get_value_type(el);
    if(vt != G_TYPE_DOUBLE && vt != G_TYPE_INT64)
    {
      *err = g_strdup_printf("liquify node '%s' coordinates must be numbers", name);
      return FALSE;
    }
    const double v = json_node_get_double(el);
    if(!isfinite(v))
    {
      *err = g_strdup_printf("liquify node '%s' coordinates must be finite", name);
      return FALSE;
    }
    if(i == 0) *ox = v;
    else *oy = v;
  }
  return TRUE;
}

static gboolean _read_number(JsonObject *o, const char *name, double *out, char **err)
{
  JsonNode *n = json_object_get_member(o, name);
  if(!n || !JSON_NODE_HOLDS_VALUE(n))
  {
    *err = g_strdup_printf("liquify node '%s' must be a number", name);
    return FALSE;
  }
  const GType vt = json_node_get_value_type(n);
  if(vt != G_TYPE_DOUBLE && vt != G_TYPE_INT64)
  {
    *err = g_strdup_printf("liquify node '%s' must be a number", name);
    return FALSE;
  }
  const double v = json_node_get_double(n);
  if(!isfinite(v))
  {
    *err = g_strdup_printf("liquify node '%s' must be finite", name);
    return FALSE;
  }
  *out = v;
  return TRUE;
}

static gboolean _read_enum_int(JsonObject *o, const char *name, const int min_v, const int max_v,
                               int *out, char **err)
{
  double v = 0.0;
  if(!_read_number(o, name, &v, err)) return FALSE;
  if(floor(v) != v || v < (double)min_v || v > (double)max_v)
  {
    *err = g_strdup_printf("liquify node '%s' must be an integer in %d..%d", name, min_v, max_v);
    return FALSE;
  }
  *out = (int)v;
  return TRUE;
}

static gboolean _read_optional_bool(JsonObject *o, const char *name, gboolean *has_val, gboolean *val,
                                    char **err)
{
  *has_val = FALSE;
  if(!json_object_has_member(o, name)) return TRUE;
  JsonNode *n = json_object_get_member(o, name);
  if(!n || JSON_NODE_HOLDS_NULL(n)) return TRUE;
  if(!JSON_NODE_HOLDS_VALUE(n) || json_node_get_value_type(n) != G_TYPE_BOOLEAN)
  {
    *err = g_strdup_printf("'%s' must be a boolean", name);
    return FALSE;
  }
  *has_val = TRUE;
  *val = json_node_get_boolean(n);
  return TRUE;
}

static void _commit_direct_pipe(dt_dev_pixelpipe_t *pipe, dt_iop_module_t *mod)
{
  dt_dev_pixelpipe_iop_t *piece = session_piece(pipe, mod);
  if(!piece) return;
  piece->enabled = mod->enabled;
  dt_iop_commit_params(mod, mod->params, mod->blend_params, pipe, piece);
}

gboolean liquify_get(const int priority, JsonBuilder *b, char **err)
{
  dt_iop_module_t *mod = _liquify_mod(priority, err);
  if(!mod) return FALSE;
  return _liquify_write_json(mod, b, err);
}

gboolean liquify_set(JsonObject *req, JsonBuilder *b, char **err)
{
  const int priority = (int)json_object_get_int_member_with_default(req, "priority", 0);
  dt_iop_module_t *mod = _liquify_mod(priority, err);
  if(!mod) return FALSE;
  if(!_pipe_geometry_ready(err)) return FALSE;

  JsonNode *paths_node = json_object_get_member(req, "paths");
  if(!paths_node || !JSON_NODE_HOLDS_ARRAY(paths_node))
  {
    *err = g_strdup("liquify_set requires a 'paths' array");
    return FALSE;
  }
  JsonArray *paths = json_node_get_array(paths_node);

  gboolean has_enabled = FALSE, enabled = FALSE;
  if(!_read_optional_bool(req, "enabled", &has_enabled, &enabled, err)) return FALSE;
  gboolean has_record = FALSE, record_history = TRUE;
  if(!_read_optional_bool(req, "record_history", &has_record, &record_history, err)) return FALSE;
  if(!has_record) record_history = TRUE;

  const guint n_paths = json_array_get_length(paths);
  int total_nodes = 0;
  int n_pts = 0;
  for(guint p_idx = 0; p_idx < n_paths; p_idx++)
  {
    JsonNode *pn = json_array_get_element(paths, p_idx);
    if(!pn || !JSON_NODE_HOLDS_ARRAY(pn))
    {
      *err = g_strdup("each liquify path must be an array of nodes");
      return FALSE;
    }
    JsonArray *path = json_node_get_array(pn);
    const guint plen = json_array_get_length(path);
    if(plen == 0)
    {
      *err = g_strdup("empty path in liquify_set");
      return FALSE;
    }
    if(total_nodes + (int)plen > _LIQUIFY_MAX_NODES)
    {
      *err = g_strdup_printf("liquify supports at most %d nodes", _LIQUIFY_MAX_NODES);
      return FALSE;
    }
    total_nodes += (int)plen;
  }

  _liquify_params_t params;
  memset(&params, 0, sizeof(params));

  typedef struct
  {
    _liquify_path_data_enum_t type;
    _liquify_node_type_enum_t node_type;
    _liquify_warp_type_enum_t warp_type;
    float control1, control2;
    int8_t prev, idx, next;
  } _parsed_node_t;

  _parsed_node_t parsed[_LIQUIFY_MAX_NODES];
  float *buf = total_nodes > 0 ? g_new(float, (size_t)total_nodes * 10) : NULL;
  const double pw = (double)_s.pipe.processed_width;
  const double ph = (double)_s.pipe.processed_height;

  int slot = 0;
  for(guint p_idx = 0; p_idx < n_paths; p_idx++)
  {
    JsonArray *path = json_array_get_array_element(paths, p_idx);
    const guint plen = json_array_get_length(path);
    for(guint j = 0; j < plen; j++)
    {
      JsonNode *nn = json_array_get_element(path, j);
      if(!nn || !JSON_NODE_HOLDS_OBJECT(nn))
      {
        g_free(buf);
        *err = g_strdup("each liquify node must be an object");
        return FALSE;
      }
      JsonObject *no = json_node_get_object(nn);
      const char *tstr = json_object_get_string_member_with_default(no, "type", NULL);
      _liquify_path_data_enum_t ntype = _LIQUIFY_PATH_INVALIDATED;
      if(!g_strcmp0(tstr, "move")) ntype = _LIQUIFY_PATH_MOVE_TO_V1;
      else if(!g_strcmp0(tstr, "line")) ntype = _LIQUIFY_PATH_LINE_TO_V1;
      else if(!g_strcmp0(tstr, "curve")) ntype = _LIQUIFY_PATH_CURVE_TO_V1;
      else
      {
        g_free(buf);
        *err = g_strdup("liquify node 'type' must be 'move', 'line', or 'curve'");
        return FALSE;
      }

      if(j == 0 && ntype != _LIQUIFY_PATH_MOVE_TO_V1)
      {
        g_free(buf);
        *err = g_strdup("first node of a liquify path must be 'move'");
        return FALSE;
      }
      if(j > 0 && ntype == _LIQUIFY_PATH_MOVE_TO_V1)
      {
        g_free(buf);
        *err = g_strdup("subsequent nodes of a liquify path must be 'line' or 'curve'");
        return FALSE;
      }

      int node_type = 0, warp_type = 0;
      double control1 = 0.0, control2 = 0.0;
      double px = 0.0, py = 0.0, sx = 0.0, sy = 0.0, rx = 0.0, ry = 0.0;
      double c1x = 0.0, c1y = 0.0, c2x = 0.0, c2y = 0.0;
      if(!_read_enum_int(no, "node_type", 0, _LIQUIFY_NODE_TYPE_LAST - 1, &node_type, err)
         || !_read_enum_int(no, "warp_type", 0, _LIQUIFY_WARP_TYPE_LAST - 1, &warp_type, err)
         || !_read_number(no, "control1", &control1, err)
         || !_read_number(no, "control2", &control2, err)
         || !_read_point_pair(no, "point", &px, &py, err)
         || !_read_point_pair(no, "strength", &sx, &sy, err)
         || !_read_point_pair(no, "radius", &rx, &ry, err)
         || !_read_point_pair(no, "ctrl1", &c1x, &c1y, err)
         || !_read_point_pair(no, "ctrl2", &c2x, &c2y, err))
      {
        g_free(buf);
        return FALSE;
      }

      parsed[slot].type = ntype;
      parsed[slot].node_type = (_liquify_node_type_enum_t)node_type;
      parsed[slot].warp_type = (_liquify_warp_type_enum_t)warp_type;
      parsed[slot].control1 = (float)CLAMP(control1, 0.0, 1.0);
      parsed[slot].control2 = (float)CLAMP(control2, 0.0, 1.0);
      parsed[slot].idx = (int8_t)slot;
      parsed[slot].prev = (j == 0) ? -1 : (int8_t)(slot - 1);
      parsed[slot].next = (j + 1 == plen) ? -1 : (int8_t)(slot + 1);

      buf[n_pts * 2] = (float)(px * pw);
      buf[n_pts * 2 + 1] = (float)(py * ph);
      n_pts++;
      buf[n_pts * 2] = (float)(sx * pw);
      buf[n_pts * 2 + 1] = (float)(sy * ph);
      n_pts++;
      buf[n_pts * 2] = (float)(rx * pw);
      buf[n_pts * 2 + 1] = (float)(ry * ph);
      n_pts++;
      if(ntype == _LIQUIFY_PATH_CURVE_TO_V1)
      {
        buf[n_pts * 2] = (float)(c1x * pw);
        buf[n_pts * 2 + 1] = (float)(c1y * ph);
        n_pts++;
        buf[n_pts * 2] = (float)(c2x * pw);
        buf[n_pts * 2 + 1] = (float)(c2y * ph);
        n_pts++;
      }

      slot++;
    }
  }

  if(n_pts > 0)
  {
    const gboolean ok1 = dt_dev_distort_backtransform_plus(&_s.dev, &_s.pipe, mod->iop_order,
                                                           DT_DEV_TRANSFORM_DIR_FORW_EXCL, buf, (size_t)n_pts);
    const gboolean ok2 = ok1 && dt_dev_distort_backtransform_plus(&_s.dev, &_s.pipe, mod->iop_order,
                                                                  DT_DEV_TRANSFORM_DIR_BACK_EXCL, buf, (size_t)n_pts);
    if(!ok2)
    {
      g_free(buf);
      *err = g_strdup("failed to backtransform liquify coordinates");
      return FALSE;
    }
    for(int i = 0; i < n_pts * 2; i++)
    {
      if(!isfinite(buf[i]))
      {
        g_free(buf);
        *err = g_strdup("non-finite backtransformed liquify coordinate");
        return FALSE;
      }
    }
  }

  const float iscale = _s.pipe.iscale;
  int bi = 0;
  for(int i = 0; i < total_nodes; i++)
  {
    _liquify_path_data_t *d = &params.nodes[i];
    d->header.type = parsed[i].type;
    d->header.node_type = parsed[i].node_type;
    d->header.selected = _LIQUIFY_LAYER_BACKGROUND;
    d->header.hovered = _LIQUIFY_LAYER_BACKGROUND;
    d->header.prev = parsed[i].prev;
    d->header.idx = parsed[i].idx;
    d->header.next = parsed[i].next;

    const float px = buf[bi++] * iscale;
    const float py = buf[bi++] * iscale;
    const float sx = buf[bi++] * iscale;
    const float sy = buf[bi++] * iscale;
    const float rx = buf[bi++] * iscale;
    const float ry = buf[bi++] * iscale;
    d->warp.point = px + py * I;
    d->warp.strength = sx + sy * I;
    d->warp.radius = rx + ry * I;
    d->warp.control1 = parsed[i].control1;
    d->warp.control2 = parsed[i].control2;
    d->warp.type = parsed[i].warp_type;
    d->warp.status = _LIQUIFY_STATUS_NONE;

    if(parsed[i].type == _LIQUIFY_PATH_CURVE_TO_V1)
    {
      const float c1x = buf[bi++] * iscale;
      const float c1y = buf[bi++] * iscale;
      const float c2x = buf[bi++] * iscale;
      const float c2y = buf[bi++] * iscale;
      d->node.ctrl1 = c1x + c1y * I;
      d->node.ctrl2 = c2x + c2y * I;
    }
  }
  g_free(buf);

  _smooth_paths_linsys(&params);
  memcpy(mod->params, &params, sizeof(params));
  if(has_enabled) mod->enabled = enabled;
  else if(total_nodes > 0) mod->enabled = TRUE;

  if(record_history)
  {
    dt_dev_add_history_item_ext(&_s.dev, mod, mod->enabled, TRUE);
    _s.dev.history_last_module = mod;
    session_changed(DT_DEV_PIPE_TOP_CHANGED);
  }
  else
  {
    _commit_direct_pipe(&_s.pipe, mod);
    if(_s.drag.ok && !_s.drag.pending) _commit_direct_pipe(&_s.drag.pipe, mod);
    if(_s.base.ok && !_s.base.pending) _commit_direct_pipe(&_s.base.pipe, mod);
    if(_s.check.ok && !_s.check.pending) _commit_direct_pipe(&_s.check.pipe, mod);
  }

  return _liquify_write_json(mod, b, err);
}
