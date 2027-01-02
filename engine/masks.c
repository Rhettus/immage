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

// masks and local adjustments: shapes, combined masks, spots, ranges, zones and sampling

#include "engine.h"
#include "common/rgb_norms.h"
#include "common/math.h"
#include "common/gaussian.h"
#include "common/color_harmony.h"
#include "common/color_ryb.h"
#include "common/colorspaces_inline_conversions.h"
// not static in its header (checker.c)
#define pair_min masks_pair_min
#include "common/illuminants.h"
#undef pair_min

static void _apply_ranges(dt_iop_module_t *m, dt_masks_form_t *root, const gboolean invert);
static void _hsl_refresh_mask_group(dt_iop_module_t *m, dt_masks_form_t *root, const char *mask_name,
                                    const gboolean invert);
static void _ranges_json(JsonBuilder *b, const dt_develop_blend_params_t *bp);
static void _channels_json(JsonBuilder *b, const GPtrArray *chans);

// ------------------------------------------------------------------ masks
// a client's mask (Lightroom's local adjustments) is a darktable mask group
// named "immage: <name>" holding its shapes, shared by the module
// instances named "<name>" that carry the mask's adjustments. all of it is
// ordinary darktable history, so stock darktable shows the same masks
#define _MASK_PREFIX "immage: "
// the longest name of a mask, in bytes (app/src/maskName.ts, MASK_NAME_BYTES).
// darktable keeps 127 of a form's or instance's name, and the longest made
// from a mask's is "immage channels: immage hsl: <name>#10000": a name cut
// short there is not found again
#define _MASK_NAME_BYTES 90

// a client mask's name from its group's, or NULL for a group that is not one
const char *masks_mask_name(const char *full)
{
  if(g_str_has_prefix(full, _MASK_PREFIX)) return full + strlen(_MASK_PREFIX);
  return NULL;
}
// the mask anchor: masks' instances run right after it, all on one input,
// so a range sampled at its output holds for every one of them
// (app/docs/dev/masks.md, "Where the instances run")
#define _MASK_ANCHOR "colorbalancergb"
// the instances masks share are named so (app/src/localMerge.ts SHARED_PREFIX)
#define _SHARED_PREFIX "immage local: "

static dt_masks_form_t *_mask_group(const char *name)
{
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    dt_masks_form_t *f = l->data;
    if(!(f->type & DT_MASKS_GROUP)) continue;
    const char *n = masks_mask_name(f->name);
    if(n && !g_strcmp0(n, name)) return f;
  }
  return NULL;
}

// a combined mask: masks' groups summed, each at an opacity of its own, so
// one instance can carry the same adjustment for several masks at their
// own strengths, as Lightroom's local adjustments add up, instead of one
// instance per mask each running the whole module. not a client mask, so
// masks_masks() passes over it
#define _COMBINED_PREFIX "immage combined: "

static dt_masks_form_t *_combined_group(const char *name)
{
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    dt_masks_form_t *f = l->data;
    if((f->type & DT_MASKS_GROUP) && g_str_has_prefix(f->name, _COMBINED_PREFIX)
       && !g_strcmp0(f->name + strlen(_COMBINED_PREFIX), name))
      return f;
  }
  return NULL;
}

// masks are darktable's flexi masks (dev-doc/masks_data_model.md). a
// mask's group, "immage: <name>", holds its drawn shapes. its range
// components are parametric elements multiplied into them, as darktable
// converts a classic drawn and parametric mask (masks/migrate_legacy.c,
// _migrate_drawn_and_parametric), in a group of their own named after the
// mask's: the instances blending in scene-referred RGB, where the ranges
// were measured, take that one, and the rest the shapes alone
#define _RANGES_PREFIX "immage ranges: "
#define _CHANNELS_PREFIX "immage channels: "
// custom picked HSL colors: global instances are "immage hsl <k>" with range
// group "immage hsl range: <k>"; masked ones are "<mask>#hsl<k>" with product
// group "immage hsl mask: immage: <mask>#<k>" intersecting the parent mask and
// channel group "immage channels: immage hsl: <mask>#<k>"
#define _HSL_PREFIX "immage hsl "
#define _HSL_RANGE_PREFIX "immage hsl range: "
#define _HSL_MASK_PREFIX "immage hsl mask: "
#define _HSL_CHAN_PREFIX "immage hsl: "

static int _hsl_parse_slot(const char *s)
{
  if(!s || !g_ascii_isdigit(s[0])) return 0;
  char *end = NULL;
  const unsigned long k = strtoul(s, &end, 10);
  return (end && *end == '\0' && k >= 1 && k <= 10000) ? (int)k : 0;
}

static gboolean _hsl_is_op(const char *op)
{
  return !g_strcmp0(op, "colorbalancergb") || !g_strcmp0(op, "colorharmonizer");
}

static int _hsl_global_slot(const dt_iop_module_t *m)
{
  if(!m || !m->multi_name_hand_edited || !_hsl_is_op(m->op)) return 0;
  if(!g_str_has_prefix(m->multi_name, _HSL_PREFIX)) return 0;
  return _hsl_parse_slot(m->multi_name + strlen(_HSL_PREFIX));
}

static int _hsl_tag_slot(const char *tag)
{
  if(!tag || !g_str_has_prefix(tag, "hsl")) return 0;
  return _hsl_parse_slot(tag + 3);
}

static dt_masks_form_t *_group_named(const char *full)
{
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    dt_masks_form_t *f = l->data;
    if((f->type & DT_MASKS_GROUP) && !g_strcmp0(f->name, full)) return f;
  }
  return NULL;
}

// a mask's group or a combined mask's
static gboolean _is_root(const dt_masks_form_t *f)
{
  return f && (f->type & DT_MASKS_GROUP)
         && (g_str_has_prefix(f->name, _MASK_PREFIX) || g_str_has_prefix(f->name, _COMBINED_PREFIX));
}

// the group with the ranges of `root`, or NULL when it has none
static dt_masks_form_t *_ranges_group(const dt_masks_form_t *root)
{
  char full[sizeof(root->name)];
  g_snprintf(full, sizeof(full), "%s%s", _RANGES_PREFIX, root->name);
  return _group_named(full);
}

// the group of the range channels of `root`, nested in its ranges group so
// that an inverted mask can invert them as one (_apply_ranges), or NULL
static dt_masks_form_t *_channels_group(const dt_masks_form_t *root)
{
  char full[sizeof(root->name)];
  g_snprintf(full, sizeof(full), "%s%s", _CHANNELS_PREFIX, root->name);
  return _group_named(full);
}

static const char *_mask_instance_tag(const dt_iop_module_t *m, const char *name);

// the mask (its group, or a combined mask's) instance `m` carries, or NULL.
// an edit made before flexi masks was converted when it was loaded, which
// gives every instance with ranges a group of its own, unnamed
// (migrate_legacy.c): its instances are known by their names then
dt_masks_form_t *masks_instance_group(const dt_iop_module_t *m)
{
  const dt_develop_blend_params_t *bp = m->blend_params;
  if(!bp || !(bp->mask_mode & DEVELOP_MASK_ENABLED)) return NULL;
  dt_masks_form_t *g = dt_is_valid_maskid(bp->mask_id) ? dt_masks_get_from_id(&_s.dev, bp->mask_id) : NULL;
  if(g && (g->type & DT_MASKS_GROUP))
  {
    if(_is_root(g)) return g;
    if(g_str_has_prefix(g->name, _RANGES_PREFIX))
    {
      dt_masks_form_t *root = _group_named(g->name + strlen(_RANGES_PREFIX));
      if(root) return root;
    }
    if(g_str_has_prefix(g->name, _HSL_MASK_PREFIX))
    {
      const char *rest = g->name + strlen(_HSL_MASK_PREFIX);
      const char *hash = strrchr(rest, '#');
      if(hash)
      {
        gchar *root_name = g_strndup(rest, hash - rest);
        dt_masks_form_t *root = _group_named(root_name);
        g_free(root_name);
        if(root) return root;
      }
    }
  }
  if(!m->multi_name_hand_edited) return NULL;
  if(g_str_has_prefix(m->multi_name, _SHARED_PREFIX))
    return _combined_group(m->multi_name + strlen(_SHARED_PREFIX));
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    dt_masks_form_t *f = l->data;
    const char *name = (f->type & DT_MASKS_GROUP) ? masks_mask_name(f->name) : NULL;
    if(name && _mask_instance_tag(m, name)) return f;
  }
  return NULL;
}

// which Immage tool owns instance `m`, so a client that lists instances can
// leave it to that tool: "mask" for a mask's own instance, "shared" for one
// several masks share, "look" for a look's, NULL for a user's
// Mood's instances that run on its subject mask (app/src/manifest.ts, moodMaps): the
// app's global maps write them, not the mask's own controls, so they are nobody's mask
static gboolean _mood_masked(const dt_iop_module_t *m)
{
  return (!g_strcmp0(m->op, "exposure") && (!g_strcmp0(m->multi_name, "moodlight")
                                             || !g_strcmp0(m->multi_name, "mooddark")))
         || (!g_strcmp0(m->op, "colorequal") && !g_strcmp0(m->multi_name, "moodmute"));
}

const char *masks_instance_owner(const dt_iop_module_t *m)
{
  if(looks_is_look(m)) return "look";
  // Match Camera's record (CAMERA_IDS in app/src/manifest.ts), never a module to show or copy
  if(m->multi_name_hand_edited && !g_strcmp0(m->op, "agx") && !g_strcmp0(m->multi_name, "match")) return "camera";
  if(_mood_masked(m)) return NULL;
  if(m->multi_name_hand_edited && g_str_has_prefix(m->multi_name, _SHARED_PREFIX)) return "shared";
  if(_hsl_global_slot(m) > 0) return "hsl";
  return masks_instance_group(m) ? "mask" : NULL;
}

// whether mask `root` holds anything to fold: an empty one is its marker
static gboolean _has_members(const dt_masks_form_t *root)
{
  for(const GList *l = root ? root->points : NULL; l; l = g_list_next(l))
    if(!dt_masks_point_is_marker(l->data)) return TRUE;
  return FALSE;
}

// dt_masks_create() with an id no form or group marker of the develop holds:
// darktable numbers forms from the clock (time() plus a counter from zero), so
static gboolean _form_id_taken(const int id)
{
  for(const GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    const dt_masks_form_t *form = l->data;
    if(form->formid == id) return TRUE;
    if(!(form->type & DT_MASKS_GROUP)) continue;
    for(const GList *p = form->points; p; p = g_list_next(p))
      if(((const dt_masks_point_group_t *)p->data)->formid == id) return TRUE;
  }
  return FALSE;
}

// an engine restarted within seconds of a save makes ids the loaded edit
// already uses, and the new form then answers to the old one's id
static dt_masks_form_t *_new_form(const dt_masks_type_t type)
{
  dt_masks_form_t *f = dt_masks_create(type);
  if(!f) return NULL;
  while(_form_id_taken(f->formid)) f->formid++;
  return f;
}

// `f` and every form under it into `set`
static void _reach(const dt_masks_form_t *f, GHashTable *set, const int depth)
{
  if(!f || depth > DT_MASKS_NESTING_MAX || g_hash_table_contains(set, f)) return;
  g_hash_table_add(set, (gpointer)f);
  if(!(f->type & DT_MASKS_GROUP)) return;
  for(const GList *l = f->points; l; l = g_list_next(l))
  {
    const dt_masks_point_group_t *pt = l->data;
    if(!dt_masks_point_is_marker(pt)) _reach(dt_masks_get_from_id(&_s.dev, pt->formid), set, depth + 1);
  }
}

// the forms mask `root` (a mask's group or a combined mask's) renders with:
// its tree, its ranges' and those of its instances, which for an older
// edit are trees of their own. darktable's conversion copies a group held
// twice, under the same name, so those go with it as well
static GHashTable *_mask_forms(const dt_masks_form_t *root)
{
  GHashTable *set = g_hash_table_new(NULL, NULL);
  _reach(root, set, 0);
  _reach(_ranges_group(root), set, 0);
  _reach(_channels_group(root), set, 0);
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    if(masks_instance_group(m) == root) _reach(dt_masks_get_from_id(&_s.dev, m->blend_params->mask_id), set, 0);
  }
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    const dt_masks_form_t *f = l->data;
    if(f != root && (f->type & DT_MASKS_GROUP) && !g_strcmp0(f->name, root->name)) _reach(f, set, 0);
  }
  return set;
}

// the forms in `old` that nothing uses any more leave the image, and `old`
// is freed: before a history item is added, which keeps all of the
// develop's forms. used is what a module renders, a mask's group, a
// combined mask's and their ranges' (the first of a name), and whatever
// another group holds
static void _free_unreached(GHashTable *old)
{
  GHashTable *live = g_hash_table_new(NULL, NULL);
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    if(!m->blend_params) continue;
    _reach(dt_masks_get_from_id(&_s.dev, m->blend_params->mask_id), live, 0);
    _reach(dt_masks_get_from_id(&_s.dev, m->blend_params->blend_mask_id), live, 0);
  }
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    const dt_masks_form_t *f = l->data;
    if(!(f->type & DT_MASKS_GROUP)) continue;
    const gboolean named = (_is_root(f) || g_str_has_prefix(f->name, _RANGES_PREFIX))
                           && _group_named(f->name) == f;
    if(named || !g_hash_table_contains(old, f)) _reach(f, live, 0);
  }
  for(GList *l = _s.dev.forms; l;)
  {
    GList *next = g_list_next(l);
    dt_masks_form_t *f = l->data;
    if(g_hash_table_contains(old, f) && !g_hash_table_contains(live, f))
    {
      _s.dev.forms = g_list_delete_link(_s.dev.forms, l);
      dt_masks_free_form(f);
    }
    l = next;
  }
  g_hash_table_destroy(live);
  g_hash_table_destroy(old);
}

// a member of `grp` referring to form `formid`
static dt_masks_point_group_t *_member(dt_masks_form_t *grp, const dt_mask_id_t formid, const int state,
                                       const float opacity)
{
  dt_masks_point_group_t *pt = calloc(1, sizeof(dt_masks_point_group_t));
  pt->formid = formid;
  pt->parentid = grp->formid;
  pt->state = state;
  pt->opacity = opacity;
  pt->group_opacity = 1.0f;
  grp->points = g_list_append(grp->points, pt);
  return pt;
}

// whether member `pt` of a combined mask is mask `root`: by reference, or,
// in an older edit, as the shape darktable put there in its place
static gboolean _holds_mask(const dt_masks_point_group_t *pt, const dt_masks_form_t *root)
{
  if(dt_masks_point_is_marker(pt)) return FALSE;
  if(pt->formid == root->formid) return TRUE;
  const dt_masks_form_t *f = dt_masks_get_from_id(&_s.dev, pt->formid);
  const size_t n = strlen(root->name);
  // a group is a mask of its own, whose name may well be "<name> #2"
  return f && !(f->type & DT_MASKS_GROUP) && !strncmp(f->name, root->name, n) && !strncmp(f->name + n, " #", 2);
}

// the combined masks holding mask `root` in an older edit's way, as one of
// its shapes, hold its group instead, whatever becomes of its shapes
static void _combined_adopt(const dt_masks_form_t *root)
{
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    dt_masks_form_t *grp = l->data;
    if(!(grp->type & DT_MASKS_GROUP) || !g_str_has_prefix(grp->name, _COMBINED_PREFIX)) continue;
    gboolean held = FALSE;
    for(GList *p = grp->points; p;)
    {
      GList *next = g_list_next(p);
      dt_masks_point_group_t *pt = p->data;
      if(_holds_mask(pt, root))
      {
        if(held)
        {
          grp->points = g_list_delete_link(grp->points, p);
          free(pt);
        }
        else
          pt->formid = root->formid;
        held = TRUE;
      }
      p = next;
    }
  }
}

// the instance of `op` named `name`, made (switched off) when missing.
// `anchored`, a new one runs after the mask anchor
dt_iop_module_t *masks_named_instance(const char *op, const char *name, const gboolean anchored,
                                      char **err)
{
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(!g_strcmp0(m->op, op) && m->multi_name_hand_edited && !g_strcmp0(m->multi_name, name))
    {
      // Removing a mask card, or deleting a named instance such as Simple's
      // B&W, marks the instance for deletion on save. If the user adds that
      // module again before saving, reuse the held module but clear its
      // tombstone and start from image defaults; otherwise it stays absent
      // from `instances` and its old parameters silently return.
      GList *gone = g_list_find(_s.deleted, m);
      if(gone)
      {
        _s.deleted = g_list_delete_link(_s.deleted, gone);
        memcpy(m->params, m->default_params, m->params_size);
        if(m->blend_params)
          memcpy(m->blend_params, m->default_blendop_params, sizeof(dt_develop_blend_params_t));
        m->enabled = FALSE;
      }
      return m;
    }
  }
  dt_iop_module_t *base = dt_iop_get_module_by_op_priority(_s.dev.iop, op, 0);
  dt_iop_module_t *m = base ? dt_dev_module_duplicate_ext(&_s.dev, base, TRUE) : NULL;
  if(!m)
  {
    *err = g_strdup_printf("cannot add an instance of '%s'", op);
    return NULL;
  }
  g_strlcpy(m->multi_name, name, sizeof(m->multi_name));
  m->multi_name_hand_edited = TRUE;
  m->enabled = FALSE;
  // a new instance starts from the defaults for this image, not the base
  // instance's edit; the image's defaults (denoise's noise profile) come
  // from reload_defaults, which duplicating does not run
  dt_iop_reload_defaults(m);
  memcpy(m->params, m->default_params, m->params_size);
  // mask instances run together after the anchor, in the working space,
  // where a range mask's sampled values hold for all of them
  // except denoise (profiled), whose noise profile holds only for the
  // camera's data where it normally runs, and haze removal, whose ambient
  // light estimate goes negative on the exposed values after the anchor,
  // which leaves a positive strength nothing to remove (hazeremoval.c,
  // t_min). a converted negative's haze removal goes after it after all
  // (masks_place_haze(), from session_changed())
  dt_iop_module_t *anchor = dt_iop_get_module_by_op_priority(_s.dev.iop, _MASK_ANCHOR, 0);
  if(anchored && anchor && m->iop_order < anchor->iop_order && g_strcmp0(op, "denoiseprofile")
     && g_strcmp0(op, "hazeremoval")
     && dt_ioppr_check_can_move_after_iop(_s.dev.iop, m, anchor))
    dt_ioppr_move_iop_after(&_s.dev, m, anchor);
  // a mask's own instance runs after the instances masks share
  // (app/src/localMerge.ts), so editing it alone, as a mask lifted out of
  // them for a drag is, leaves their output to the pipe cache
  if(anchored && !g_str_has_prefix(name, _SHARED_PREFIX))
  {
    dt_iop_module_t *last = NULL;
    for(GList *l = _s.dev.iop; l; l = g_list_next(l))
    {
      dt_iop_module_t *s = l->data;
      if(s != m && !g_strcmp0(s->op, op) && g_str_has_prefix(s->multi_name, _SHARED_PREFIX)
         && (!last || s->iop_order > last->iop_order))
        last = s;
    }
    if(last && m->iop_order < last->iop_order && dt_ioppr_check_can_move_after_iop(_s.dev.iop, m, last))
      dt_ioppr_move_iop_after(&_s.dev, m, last);
  }
  _s.iop_gen++;
  session_changed(DT_DEV_PIPE_REMOVE);
  return m;
}

// a mask's haze removal runs ahead of the anchor (masks_named_instance()),
// which on a converted negative is the film, before negadoctor inverts it.
// while negadoctor is on, the masks' instances run after the anchor instead,
// on the print, whose values keep the ambient light estimate positive as the
// Negative panel's Dehaze does (manifest.ts, hazeremoval#negative); turning
// the conversion off moves them back after the base instance. they move
// together, in pipe order, so the shared ones stay ahead of a mask's own.
// returns whether any moved
gboolean masks_place_haze(void)
{
  const dt_iop_module_t *neg = dt_iop_get_module_by_op_priority(_s.dev.iop, "negadoctor", 0);
  const gboolean converted = neg && neg->enabled;
  dt_iop_module_t *anchor = dt_iop_get_module_by_op_priority(_s.dev.iop, _MASK_ANCHOR, 0);
  dt_iop_module_t *base = dt_iop_get_module_by_op_priority(_s.dev.iop, "hazeremoval", 0);
  if(!anchor || !base) return FALSE;
  GList *haze = NULL;
  gboolean wrong = FALSE;
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(m == base || g_strcmp0(m->op, "hazeremoval") || !masks_instance_owner(m)) continue;
    haze = g_list_prepend(haze, m);
    wrong |= converted ? m->iop_order < anchor->iop_order : m->iop_order > anchor->iop_order;
  }
  haze = g_list_reverse(haze);
  gboolean moved = FALSE;
  dt_iop_module_t *prev = converted ? anchor : base;
  for(GList *l = wrong ? haze : NULL; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(dt_ioppr_check_can_move_after_iop(_s.dev.iop, m, prev) && dt_ioppr_move_iop_after(&_s.dev, m, prev))
      moved = TRUE;
    prev = m;
  }
  g_list_free(haze);
  return moved;
}

// darktable's brush renders a stroke of one point over the whole image: its
// own brush tool never stores one, but adds a second point beside a single
// click (masks/brush.c, guipoints_count == 1), 0.01 preview pixels away. a
// one-point brush `f` gets that second point, about as far in input units
static void _brush_second_point(dt_masks_form_t *f)
{
  if(!f || !(f->type & DT_MASKS_BRUSH) || g_list_length(f->points) != 1) return;
  dt_masks_point_brush_t *b = malloc(sizeof(dt_masks_point_brush_t));
  memcpy(b, f->points->data, sizeof(dt_masks_point_brush_t));
  const float d[2] = { 1e-5f, -1e-5f };
  for(int k = 0; k < 2; k++)
  {
    b->corner[k] += d[k];
    b->ctrl1[k] += d[k];
    b->ctrl2[k] += d[k];
  }
  f->points = g_list_append(f->points, b);
}

void masks_repair_brushes(void)
{
  for(GList *l = _s.dev.forms; l; l = g_list_next(l)) _brush_second_point(l->data);
  for(GList *h = _s.dev.history; h; h = g_list_next(h))
  {
    const dt_dev_history_item_t *item = h->data;
    for(GList *l = item->forms; l; l = g_list_next(l)) _brush_second_point(l->data);
  }
}

// a point of the shown image (0-1 across its width and height) as darktable
// stores shape points: in the input image, before any distortion, 0-1
static void _to_input(const float x, const float y, float *ix, float *iy)
{
  float p[2] = { x * _s.pipe.processed_width, y * _s.pipe.processed_height };
  session_distort(&_s.pipe, TRUE, 0, DT_DEV_TRANSFORM_DIR_ALL, p, 1);
  *ix = p[0] / _s.pipe.iwidth;
  *iy = p[1] / _s.pipe.iheight;
}

// distances and angles survive the distortion only approximately; they are
// measured between transformed points, in input pixels
static void _to_input_vec(const float x, const float y, const float dx, const float dy,
                          float *len, float *angle)
{
  float ax, ay, bx, by;
  _to_input(x, y, &ax, &ay);
  _to_input(x + dx, y + dy, &bx, &by);
  const float vx = (bx - ax) * _s.pipe.iwidth, vy = (by - ay) * _s.pipe.iheight;
  *len = hypotf(vx, vy);
  *angle = atan2f(vy, vx);
}

// one shape of a mask, from the client's description in shown-image units:
//   ellipse: x, y (center), rx, ry (radii, both as fractions of the shown
//            width, so rx = ry is a circle), angle (degrees, clockwise),
//            feather (0-1, inward)
//   gradient: x, y (where it is half on), angle (degrees, the direction it
//             fades toward), width (the fade, as a fraction of the shown
//             image's diagonal), curvature (the bend, 0 straight: at
//             `across` from x, y along the edge, it lies curvature * across^2
//             against the angle, both in shown diagonals), fade ("sigmoid"
//             for darktable's soft fade, linear without it)
//   brush:   points [[x, y], ...], size (fraction of the shown width),
//            hardness (0-1), density (0-1)
//   path:    points [[x, y, ctrl1x, ctrl1y, ctrl2x, ctrl2y], ...] (closed,
//            at least 3), feather (border as a fraction of the input's
//            shorter side, outward), optional smooth [bool, ...] (TRUE for
//            darktable's NORMAL auto-curve state, FALSE for USER) and
//            optional borders [[b0, b1], ...] when points have uneven borders
static dt_masks_form_t *_path_form(JsonArray *pts, JsonArray *smooth, JsonArray *borders, const float feather)
{
  const guint n = pts ? json_array_get_length(pts) : 0;
  if(n < 3) return NULL;
  const guint sn = smooth ? json_array_get_length(smooth) : 0;
  const guint bn = borders ? json_array_get_length(borders) : 0;
  dt_masks_form_t *f = _new_form(DT_MASKS_PATH);
  for(guint j = 0; j < n; j++)
  {
    JsonArray *c = json_array_get_array_element(pts, j);
    if(!c || json_array_get_length(c) < 6)
    {
      dt_masks_free_form(f);
      return NULL;
    }
    dt_masks_point_path_t *pt = calloc(1, sizeof(dt_masks_point_path_t));
    _to_input(json_array_get_double_element(c, 0), json_array_get_double_element(c, 1), &pt->corner[0], &pt->corner[1]);
    _to_input(json_array_get_double_element(c, 2), json_array_get_double_element(c, 3), &pt->ctrl1[0], &pt->ctrl1[1]);
    _to_input(json_array_get_double_element(c, 4), json_array_get_double_element(c, 5), &pt->ctrl2[0], &pt->ctrl2[1]);
    JsonArray *b = j < bn ? json_array_get_array_element(borders, j) : NULL;
    if(b && json_array_get_length(b) >= 2)
    {
      pt->border[0] = CLAMP(json_array_get_double_element(b, 0), 0.0, 1.0);
      pt->border[1] = CLAMP(json_array_get_double_element(b, 1), 0.0, 1.0);
    }
    else
      pt->border[0] = pt->border[1] = feather;
    pt->state = (j < sn && json_array_get_boolean_element(smooth, j))
      ? DT_MASKS_POINT_STATE_NORMAL : DT_MASKS_POINT_STATE_USER;
    f->points = g_list_append(f->points, pt);
  }
  return f;
}

static dt_masks_form_t *_shape(JsonObject *o, char **err)
{
  const char *type = json_object_get_string_member_with_default(o, "type", "");
  const float x = json_object_get_double_member_with_default(o, "x", 0.5);
  const float y = json_object_get_double_member_with_default(o, "y", 0.5);
  const float pw = _s.pipe.processed_width, ph = _s.pipe.processed_height;
  const float imin = MIN(_s.pipe.iwidth, _s.pipe.iheight);

  if(!g_strcmp0(type, "ellipse"))
  {
    const float rx = json_object_get_double_member_with_default(o, "rx", 0.2);
    const float ry = json_object_get_double_member_with_default(o, "ry", 0.2);
    const float a = json_object_get_double_member_with_default(o, "angle", 0.0) * M_PI / 180.0;
    const float feather = CLAMP(json_object_get_double_member_with_default(o, "feather", 0.5), 0.0, 0.95);
    dt_masks_form_t *f = _new_form(DT_MASKS_ELLIPSE);
    dt_masks_point_ellipse_t *e = calloc(1, sizeof(dt_masks_point_ellipse_t));
    _to_input(x, y, &e->center[0], &e->center[1]);
    float la, lb, aa, ab;
    // the two semi-axes as offsets in shown-image units, y scaled to width
    _to_input_vec(x, y, rx * cosf(a), rx * sinf(a) * pw / ph, &la, &aa);
    _to_input_vec(x, y, -ry * sinf(a), ry * cosf(a) * pw / ph, &lb, &ab);
    // feather inward, as Lightroom's: the full effect stops short of the
    // edge by the feather, and darktable's border carries it to the edge
    e->radius[0] = MAX(0.002f, la * (1.0f - feather) / imin);
    e->radius[1] = MAX(0.002f, lb * (1.0f - feather) / imin);
    e->rotation = aa * 180.0f / M_PI;
    e->flags = DT_MASKS_ELLIPSE_PROPORTIONAL;
    e->border = MAX(0.001f, feather / (1.0f - feather));
    f->points = g_list_append(f->points, e);
    return f;
  }
  if(!g_strcmp0(type, "gradient"))
  {
    const float a = json_object_get_double_member_with_default(o, "angle", 90.0) * M_PI / 180.0;
    const float width = CLAMP(json_object_get_double_member_with_default(o, "width", 0.3), 0.001, 2.0);
    dt_masks_form_t *f = _new_form(DT_MASKS_GRADIENT);
    dt_masks_point_gradient_t *g = calloc(1, sizeof(dt_masks_point_gradient_t));
    _to_input(x, y, &g->anchor[0], &g->anchor[1]);
    float len, ang;
    _to_input_vec(x, y, cosf(a) * 0.01f, sinf(a) * 0.01f * pw / ph, &len, &ang);
    g->rotation = -ang * 180.0f / M_PI + 90.0f;
    // darktable fades over twice the compression, in input diagonals
    const float diag = hypotf(pw, ph) / hypotf(_s.pipe.iwidth, _s.pipe.iheight);
    g->compression = width / 2.0f * diag;
    g->steepness = 0.0f;
    // a length over a length squared, so it scales the other way. not held to
    // darktable's +-2: a crop takes the same bend past it
    g->curvature = json_object_get_double_member_with_default(o, "curvature", 0.0) / diag;
    g->state = g_strcmp0(json_object_get_string_member_with_default(o, "fade", ""), "sigmoid")
      ? DT_MASKS_GRADIENT_STATE_LINEAR : DT_MASKS_GRADIENT_STATE_SIGMOIDAL;
    f->points = g_list_append(f->points, g);
    return f;
  }
  if(!g_strcmp0(type, "brush"))
  {
    JsonArray *pts = json_object_has_member(o, "points") ? json_object_get_array_member(o, "points") : NULL;
    const guint n = pts ? json_array_get_length(pts) : 0;
    if(n == 0)
    {
      *err = g_strdup("a brush stroke needs points");
      return NULL;
    }
    const float size = json_object_get_double_member_with_default(o, "size", 0.05);
    const float hardness = CLAMP(json_object_get_double_member_with_default(o, "hardness", 0.5), 0.0, 1.0);
    const float density = CLAMP(json_object_get_double_member_with_default(o, "density", 1.0), 0.0, 1.0);
    // the stroke's radius in input units, as darktable's brush keeps it
    float len, ang;
    _to_input_vec(x, y, size / 2.0f, 0.0f, &len, &ang);
    const float border = MAX(0.0005f, len / imin);
    dt_masks_form_t *f = _new_form(DT_MASKS_BRUSH);
    for(guint k = 0; k < n; k++)
    {
      JsonArray *p = json_array_get_array_element(pts, k);
      dt_masks_point_brush_t *b = calloc(1, sizeof(dt_masks_point_brush_t));
      _to_input(json_array_get_double_element(p, 0), json_array_get_double_element(p, 1),
                &b->corner[0], &b->corner[1]);
      b->ctrl1[0] = b->ctrl2[0] = b->corner[0];
      b->ctrl1[1] = b->ctrl2[1] = b->corner[1];
      b->border[0] = b->border[1] = border;
      b->hardness = hardness;
      b->density = density;
      b->state = DT_MASKS_POINT_STATE_NORMAL;
      f->points = g_list_append(f->points, b);
    }
    _brush_second_point(f);
    return f;
  }
  if(!g_strcmp0(type, "path"))
  {
    JsonArray *pts = json_object_has_member(o, "points") ? json_object_get_array_member(o, "points") : NULL;
    JsonArray *smooth = json_object_has_member(o, "smooth") ? json_object_get_array_member(o, "smooth") : NULL;
    JsonArray *borders = json_object_has_member(o, "borders") ? json_object_get_array_member(o, "borders") : NULL;
    const float feather = CLAMP(json_object_get_double_member_with_default(o, "feather", 0.005), 0.0, 1.0);
    dt_masks_form_t *f = _path_form(pts, smooth, borders, feather);
    if(!f)
    {
      *err = g_strdup("a path needs at least 3 points");
      return NULL;
    }
    return f;
  }
  *err = g_strdup_printf("unknown shape '%s'", type);
  return NULL;
}

// `paths` of component k as darktable path shapes, appended to `grp`
// and named "#k.i", `mark` before a hole's "-". `*bottom` while nothing
// is under them in the group: the first then takes no operator. `off`,
// kept but disabled, which darktable's group passes over (masks/group.c)
static gboolean _object_paths(dt_masks_form_t *grp, JsonArray *paths, const char *name, const guint k,
                              const char *tag, const char *mark, const float feather,
                              const gboolean subtract, const gboolean off, gboolean *bottom)
{
  gboolean any = FALSE;
  for(guint i = 0; paths && i < json_array_get_length(paths); i++)
  {
    JsonObject *po = json_array_get_object_element(paths, i);
    JsonArray *pts = json_object_get_array_member(po, "points");
    dt_masks_form_t *f = _path_form(pts, NULL, NULL, feather);
    if(!f) continue;
    // the name keeps which component a path belongs to, and whether it is a
    // hole, for reading the component back
    const gboolean hole = json_object_get_boolean_member_with_default(po, "hole", FALSE);
    g_snprintf(f->name, sizeof(f->name), "%s%s #%u.%u%s%s%s", _MASK_PREFIX, name, k + 1, i + 1, tag, mark,
               hole ? "-" : "");
    _s.dev.forms = g_list_append(_s.dev.forms, f);
    dt_masks_point_group_t *gp = calloc(1, sizeof(dt_masks_point_group_t));
    gp->formid = f->formid;
    gp->parentid = grp->formid;
    gp->state = DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE;
    // a hole takes away from the object, an added object's outline adds to
    // the mask; a subtracted object with holes is built in a group of its own
    // (_object_component), where its outline adds to the object
    if(!*bottom)
      gp->state |= (hole != subtract) ? DT_MASKS_STATE_DIFFERENCE : DT_MASKS_STATE_UNION;
    if(off) gp->state |= DT_MASKS_STATE_DISABLE;
    gp->opacity = 1.0f;
    grp->points = g_list_append(grp->points, gp);
    if(!off) *bottom = FALSE;
    any = TRUE;
  }
  return any;
}

// whether any of `paths` is a hole
static gboolean _has_hole(JsonArray *paths)
{
  for(guint i = 0; paths && i < json_array_get_length(paths); i++)
    if(json_object_get_boolean_member_with_default(json_array_get_object_element(paths, i), "hole", FALSE))
      return TRUE;
  return FALSE;
}

// `paths` of component k as _object_paths() appends them, except that a
// subtracted object with holes goes in a classic group of its own, outlines
// adding and holes taking away, which takes away from `grp` as one member.
// darktable folds a group's members in order, so flat, with the object's
// outline taking away and its holes adding back, the holes would add the
// subject outright, even outside what is under them (an AI Background
// subtracted from a brush stroke would add the whole subject back). the
// group has no marker, so dt_masks_group_mark_classic_runs folds it with the
// rest. one kept `off` stays flat: darktable passes over it either way
static gboolean _object_component(dt_masks_form_t *grp, JsonArray *paths, const char *name, const guint k,
                                  const char *tag, const char *mark, const float feather,
                                  const gboolean subtract, const gboolean off, gboolean *bottom)
{
  if(!subtract || off || !_has_hole(paths))
    return _object_paths(grp, paths, name, k, tag, mark, feather, subtract, off, bottom);
  dt_masks_form_t *obj = _new_form(DT_MASKS_GROUP);
  _s.dev.forms = g_list_append(_s.dev.forms, obj);
  gboolean inner = TRUE;
  const gboolean any = _object_paths(obj, paths, name, k, tag, mark, feather, FALSE, FALSE, &inner);
  if(!any)
  {
    _s.dev.forms = g_list_remove(_s.dev.forms, obj);
    dt_masks_free_form(obj);
    return FALSE;
  }
  _member(grp, obj->formid,
          DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | (*bottom ? 0 : DT_MASKS_STATE_DIFFERENCE), 1.0f);
  *bottom = FALSE;
  return TRUE;
}

static void _set_channel(dt_develop_blend_params_t *bp, const int ch, const float lim[4], const gboolean invert);

// component k's backdrop: a parametric shape taking hz window `range` out,
// named "#k~", or "#k~off" turned off, intersecting what is in `grp` so
// far, or `disabled`. darktable evaluates a parametric shape with the
// module's blend parameters (masks/parametric.c), which never invert it
// (_apply_ranges), so its own channel takes the color out
static void _backdrop_shape(dt_masks_form_t *grp, JsonArray *range, const char *name, const guint k,
                            const gboolean turned_off, const gboolean disabled)
{
  dt_develop_blend_params_t bp = { 0 };
  float lim[4];
  for(int i = 0; i < 4; i++) lim[i] = CLAMP(json_array_get_double_element(range, i), 0.0, 1.0);
  _set_channel(&bp, DEVELOP_BLENDIF_hz_in, lim, TRUE);
  dt_masks_form_t *f = _new_form(DT_MASKS_PARAMETRIC);
  dt_masks_point_parametric_t *pp = calloc(1, sizeof(dt_masks_point_parametric_t));
  pp->blendif = bp.blendif;
  memcpy(pp->blendif_parameters, bp.blendif_parameters, sizeof(pp->blendif_parameters));
  memcpy(pp->blendif_boost_factors, bp.blendif_boost_factors, sizeof(pp->blendif_boost_factors));
  pp->colorspace = DEVELOP_BLEND_CS_RGB_SCENE;
  // the channel darktable's mask panel shows it as
  const dt_iop_gui_blendif_channel_t *chans = dt_develop_blendif_channels_for_csp(DEVELOP_BLEND_CS_RGB_SCENE);
  for(int c = 0; chans && chans[c].label; c++)
    if(chans[c].param_channels[0] == DEVELOP_BLENDIF_hz_in) pp->channel = c;
  f->points = g_list_append(f->points, pp);
  g_snprintf(f->name, sizeof(f->name), "%s%s #%u~%s", _MASK_PREFIX, name, k + 1, turned_off ? "off" : "");
  _s.dev.forms = g_list_append(_s.dev.forms, f);
  dt_masks_point_group_t *gp = calloc(1, sizeof(dt_masks_point_group_t));
  gp->formid = f->formid;
  gp->parentid = grp->formid;
  gp->state = DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_INTERSECTION;
  if(disabled) gp->state |= DT_MASKS_STATE_DISABLE;
  gp->opacity = 1.0f;
  grp->points = g_list_append(grp->points, gp);
}

// a component's backdrop shape, "#k~" or "#k~off"
static gboolean _is_backdrop_shape(const dt_masks_form_t *f)
{
  const char *hash = strrchr(f->name, '#');
  return (f->type & DT_MASKS_PARAMETRIC) && hash && strchr(hash, '~');
}

// an "object" component's paths as darktable path shapes, appended to `grp`.
// with a `backdrop` {range, paths, plain} (_backdrop), as the mask's first
// shape: its edge outline, less the backdrop's color, or its outline inset
// a whole feather, whose feather ends at the edge. the edge's feather ends
// at the color, and the subject keeps the inset outline's mask.
// darktable's group folds in list order, union by max and intersection by
// min (masks/group.c), so the edge outline goes first, then the backdrop
// shape, then the inset outline. anywhere else the backdrop shape would
// take the color out of the shapes before it, so there, or turned `off`,
// the plain outline "#k.i^" serves, as a selection without a backdrop
// would be traced. the parts not used are kept disabled, so turning it
// back on, or moving the shape first, finds them
static gboolean _object_shapes(dt_masks_form_t *grp, JsonObject *o, const char *name, const guint k,
                               const gboolean first, char **err)
{
  JsonArray *paths = json_object_has_member(o, "paths") ? json_object_get_array_member(o, "paths") : NULL;
  const gboolean subtract = !g_strcmp0(json_object_get_string_member_with_default(o, "mode", "add"), "subtract");
  const float feather = CLAMP(json_object_get_double_member_with_default(o, "feather", _OBJECT_FEATHER), 0.0, 0.1);
  // a Depth Range's band rides along in the names, as nothing else in
  // darktable's shapes can carry it
  JsonArray *depth = json_object_has_member(o, "depth") ? json_object_get_array_member(o, "depth") : NULL;
  gchar tag[3 * G_ASCII_DTOSTR_BUF_SIZE + 4] = "";
  if(depth && json_array_get_length(depth) == 2)
  {
    gchar lo[G_ASCII_DTOSTR_BUF_SIZE], hi[G_ASCII_DTOSTR_BUF_SIZE], fe[G_ASCII_DTOSTR_BUF_SIZE];
    g_ascii_formatd(lo, sizeof(lo), "%.3f", json_array_get_double_element(depth, 0));
    g_ascii_formatd(hi, sizeof(hi), "%.3f", json_array_get_double_element(depth, 1));
    g_ascii_formatd(fe, sizeof(fe), "%.4f", feather);
    g_snprintf(tag, sizeof(tag), "@%s,%s,%s", lo, hi, fe);
  }
  JsonObject *bd = json_object_has_member(o, "backdrop") ? json_object_get_object_member(o, "backdrop") : NULL;
  JsonArray *range = bd && json_object_has_member(bd, "range") ? json_object_get_array_member(bd, "range") : NULL;
  JsonArray *edge = bd && json_object_has_member(bd, "paths") ? json_object_get_array_member(bd, "paths") : NULL;
  JsonArray *plain = bd && json_object_has_member(bd, "plain") ? json_object_get_array_member(bd, "plain") : NULL;
  const gboolean off = bd && json_object_get_boolean_member_with_default(bd, "off", FALSE);
  gboolean bottom = first;
  gboolean any;
  if(range && json_array_get_length(range) == 4 && edge && json_array_get_length(edge))
  {
    // a backdrop made before the plain outline was kept has none: its
    // inset outline stands in
    const gboolean use = first && !subtract && !depth && !off;
    const gboolean have_plain = plain && json_array_get_length(plain);
    _object_paths(grp, edge, name, k, tag, "~", feather, subtract, !use, &bottom);
    _backdrop_shape(grp, range, name, k, off, !use);
    any = _object_component(grp, paths, name, k, tag, "", feather, subtract, !use && have_plain, &bottom);
    if(have_plain) any |= _object_component(grp, plain, name, k, tag, "^", feather, subtract, use, &bottom);
  }
  else
    any = _object_component(grp, paths, name, k, tag, "", feather, subtract, FALSE, &bottom);
  if(!any) *err = g_strdup("an object component needs paths");
  return any;
}

// the blur sigma, in input pixels, that stands for a feather of 1 (a path's
// border, as a share of the image's shorter side, fading linearly outward over
// that width): a ramp of width W has a standard deviation of W / sqrt(12), 0.29 W
#define _PIXEL_BLUR 0.29f

// an "object" component whose mask is stored as pixels (the request's
// `pixels`: {entry, width, height, bpc, producer}, written by the AI thread,
// ai.c _pixels_json): one DT_MASKS_OBJECT form, as darktable's object tool
// commits it (object.c, _finalize_raster and _commit_pixels): its points are
// the sidecar reference, then the prompts in click order, input-image
// normalized. no file work here: the entry is already written, and the pipe
// reads it. a box is not a prompt darktable keeps (object.c derives its own
// from the mask), so it lives only in the recipe. the form is one member of
// `grp`, taking away with DT_MASKS_STATE_DIFFERENCE where the object does,
// and the `feather` (0 when none is given: the pixels carry the model's own
// edge) is the member's element-scope blur
static dt_masks_point_group_t *_object_pixels_mark(dt_masks_form_t *grp, JsonObject *o, const char *name,
                                                  const guint k, const char *mark, const int state, char **err);

// a pixel object over a plain backdrop (`backdrop` {range, off}), as the
// mask's first shape: the matte grown a little, less the backdrop's color,
// with the matte eased a little inside its own soft edge. the model's matte
// is made at about 1024 pixels, so on a full-size photo its edge is soft
// over many pixels and spills onto the backdrop as a halo; the color, read
// at full size, stops it there and takes in strands just outside the matte,
// and the eased matte keeps the parts of the subject in the backdrop's
// color. on a synthetic subject before flat blue, against the outline paths
// and color _object_shapes makes: the mask 1-3 px outside 0.08 (paths 0.13),
// strands outside the outline 0.14 (0.01), a backdrop-colored part inside
// 0.12 (0.08), the rim 1-3 px inside 0.93 (0.93). the grow is a blur of
// _BACKDROP_GROW of the shorter side lifted by _BACKDROP_LIFT, the ease
// darktable's mask brightness at -_BACKDROP_EASE, both element refinements
// of the one stored entry, so the user's feather stays the blur of the
// eased member. elsewhere in the mask, subtracted or turned `off`, the
// plain matte serves; the members not used are kept
// disabled, as _object_shapes keeps its paths
#define _BACKDROP_GROW 0.004f
#define _BACKDROP_LIFT 0.8f
#define _BACKDROP_EASE 0.4f

static gboolean _object_pixels(dt_masks_form_t *grp, JsonObject *o, const char *name, const guint k,
                               const gboolean first, char **err)
{
  const gboolean subtract = !g_strcmp0(json_object_get_string_member_with_default(o, "mode", "add"), "subtract");
  const int op = subtract ? DT_MASKS_STATE_DIFFERENCE : DT_MASKS_STATE_UNION;
  const int shown = DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE;
  JsonObject *bd = json_object_has_member(o, "backdrop") ? json_object_get_object_member(o, "backdrop") : NULL;
  JsonArray *range = bd && json_object_has_member(bd, "range") ? json_object_get_array_member(bd, "range") : NULL;
  const gboolean has_bd = range && json_array_get_length(range) == 4;
  const gboolean off = has_bd && json_object_get_boolean_member_with_default(bd, "off", FALSE);
  const gboolean use = has_bd && first && !subtract && !off;
  const float side = MIN(_s.pipe.iwidth, _s.pipe.iheight);
  if(has_bd)
  {
    dt_masks_point_group_t *edge
      = _object_pixels_mark(grp, o, name, k, "~", shown | (first ? 0 : op) | (use ? 0 : DT_MASKS_STATE_DISABLE), err);
    if(!edge) return FALSE;
    edge->refinement.enabled = DT_MASKS_REFINE_ELEMENT;
    edge->refinement.blur_radius = _BACKDROP_GROW * side;
    edge->refinement.brightness = _BACKDROP_LIFT;
    _backdrop_shape(grp, range, name, k, off, !use);
  }
  dt_masks_point_group_t *pt
    = _object_pixels_mark(grp, o, name, k, "", shown | (first && !use ? 0 : use ? DT_MASKS_STATE_UNION : op), err);
  if(!pt) return FALSE;
  const float feather = CLAMP(json_object_get_double_member_with_default(o, "feather", 0.0), 0.0, 0.1);
  const float blur = feather * _PIXEL_BLUR * side;
  if(blur > 0.1f || use)
  {
    pt->refinement.enabled = DT_MASKS_REFINE_ELEMENT;
    pt->refinement.blur_radius = blur > 0.1f ? blur : 0.0f;
    if(use) pt->refinement.brightness = -_BACKDROP_EASE;
  }
  return TRUE;
}

// one DT_MASKS_OBJECT form of an object component's stored pixels, named
// "#k" and `mark`, its member of `grp` in `state`
static dt_masks_point_group_t *_object_pixels_mark(dt_masks_form_t *grp, JsonObject *o, const char *name,
                                                  const guint k, const char *mark, const int state, char **err)
{
  JsonObject *px = json_object_get_object_member(o, "pixels");
  const char *entry = json_object_get_string_member_with_default(px, "entry", "");
  if(!entry[0] || strlen(entry) >= DT_DTDATA_ENTRY_LEN || strpbrk(entry, "/\\"))
  {
    *err = g_strdup("an object component's pixels need a sidecar entry");
    return NULL;
  }
  dt_masks_point_object_t *head = calloc(1, sizeof(dt_masks_point_object_t));
  g_strlcpy(head->ref.entry, entry, sizeof(head->ref.entry));
  head->ref.kind = DT_DTDATA_KIND_MASK;
  head->ref.origin = DT_DTDATA_ORIGIN_REGENERABLE;
  head->ref.width = (int)json_object_get_int_member_with_default(px, "width", 0);
  head->ref.height = (int)json_object_get_int_member_with_default(px, "height", 0);
  head->ref.bpc = (int)json_object_get_int_member_with_default(px, "bpc", 8);
  g_strlcpy(head->ref.producer, json_object_get_string_member_with_default(px, "producer", ""),
            sizeof(head->ref.producer));
  dt_masks_form_t *f = _new_form(DT_MASKS_OBJECT);
  f->points = g_list_append(NULL, head);
  JsonObject *ai = json_object_has_member(o, "ai") ? json_object_get_object_member(o, "ai") : NULL;
  JsonArray *pts = ai && !g_strcmp0(json_object_get_string_member_with_default(ai, "kind", ""), "object")
                   && json_object_has_member(ai, "points") ? json_object_get_array_member(ai, "points") : NULL;
  for(guint i = 0; pts && i < json_array_get_length(pts); i++)
  {
    JsonArray *pt = json_array_get_array_element(pts, i);
    if(!pt || json_array_get_length(pt) < 2) continue;
    dt_masks_point_object_t *prompt = calloc(1, sizeof(dt_masks_point_object_t));
    float x, y;
    _to_input(json_array_get_double_element(pt, 0), json_array_get_double_element(pt, 1), &x, &y);
    prompt->prompt.pos[0] = x;
    prompt->prompt.pos[1] = y;
    prompt->prompt.label = json_array_get_length(pt) > 2 && json_array_get_double_element(pt, 2) == 0.0 ? 0.0f : 1.0f;
    f->points = g_list_append(f->points, prompt);
  }
  g_snprintf(f->name, sizeof(f->name), "%s%s #%u%s", _MASK_PREFIX, name, k + 1, mark);
  _s.dev.forms = g_list_append(_s.dev.forms, f);
  return _member(grp, f->formid, state, 1.0f);
}

// a path just beyond the input image's edges, first in `grp`, named "#0"
// so reading the mask back passes over it
static void _base_shape(dt_masks_form_t *grp, const char *name)
{
  static const float corners[4][2] = { { -0.1f, -0.1f }, { 1.1f, -0.1f }, { 1.1f, 1.1f }, { -0.1f, 1.1f } };
  dt_masks_form_t *f = _new_form(DT_MASKS_PATH);
  for(int j = 0; j < 4; j++)
  {
    dt_masks_point_path_t *pt = calloc(1, sizeof(dt_masks_point_path_t));
    pt->corner[0] = pt->ctrl1[0] = pt->ctrl2[0] = corners[j][0];
    pt->corner[1] = pt->ctrl1[1] = pt->ctrl2[1] = corners[j][1];
    pt->state = DT_MASKS_POINT_STATE_USER;
    f->points = g_list_append(f->points, pt);
  }
  g_snprintf(f->name, sizeof(f->name), "%s%s #0", _MASK_PREFIX, name);
  _s.dev.forms = g_list_append(_s.dev.forms, f);
  dt_masks_point_group_t *gp = calloc(1, sizeof(dt_masks_point_group_t));
  gp->formid = f->formid;
  gp->parentid = grp->formid;
  gp->state = DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE;
  gp->opacity = 1.0f;
  grp->points = g_list_append(grp->points, gp);
}

// a mask's whole-frame base, from _base_shape()
static gboolean _is_base_shape(const dt_masks_form_t *f)
{
  return g_str_has_suffix(f->name, " #0");
}

// the shapes that narrow a mask as darktable's parametric masks, rather
// than drawing it: they go into the instances' blend parameters
static gboolean _is_range(const char *type)
{
  return !g_strcmp0(type, "luminance") || !g_strcmp0(type, "color") || !g_strcmp0(type, "parametric");
}

static void _combined_member_changed(const dt_masks_form_t *root, const gboolean removed);
static void _ranges_into(dt_develop_blend_params_t *bp, JsonArray *list);

// the ranges `list` of mask `root` as its ranges group (_RANGES_PREFIX):
// one parametric element per channel, as darktable converts a classic
// mask's channels (migrate_legacy.c, _build_channel_forms), multiplied
// together and into `root`'s shapes when it has any. without ranges the
// group is left unnamed and empty, for _free_unreached()
static void _set_ranges_group(dt_masks_form_t *root, JsonArray *list)
{
  dt_develop_blend_params_t bp = { 0 };
  _ranges_into(&bp, list);
  dt_masks_form_t *grp = _ranges_group(root);
  if(!bp.blendif)
  {
    if(grp)
    {
      g_list_free_full(grp->points, free);
      grp->points = NULL;
      grp->name[0] = '\0';
    }
    return;
  }
  if(!grp)
  {
    grp = _new_form(DT_MASKS_GROUP);
    g_snprintf(grp->name, sizeof(grp->name), "%s%s", _RANGES_PREFIX, root->name);
    _s.dev.forms = g_list_append(_s.dev.forms, grp);
  }
  g_list_free_full(grp->points, free);
  // cleared first: the marker's new id is checked against every group's
  // points in the forms, this one's included (masks.c, _id_taken)
  grp->points = NULL;
  grp->points = g_list_append(NULL, dt_masks_marker_new(_s.dev.forms, grp, DT_MASKS_STATE_FLEXI_PRODUCT));
  // the channels multiply together in a group of their own, a member of
  // this one beside the shapes: inverting a mask with ranges inverts each of
  // the two, as one (_apply_ranges), never the channels one by one
  dt_masks_form_t *chg = _channels_group(root);
  if(!chg)
  {
    chg = _new_form(DT_MASKS_GROUP);
    g_snprintf(chg->name, sizeof(chg->name), "%s%s", _CHANNELS_PREFIX, root->name);
    _s.dev.forms = g_list_append(_s.dev.forms, chg);
  }
  g_list_free_full(chg->points, free);
  chg->points = NULL;
  chg->points = g_list_append(NULL, dt_masks_marker_new(_s.dev.forms, chg, DT_MASKS_STATE_FLEXI_PRODUCT));
  if(_has_members(root))
    _member(grp, root->formid, DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_UNION, 1.0f);
  _member(grp, chg->formid, DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_UNION, 1.0f);
  const dt_iop_gui_blendif_channel_t *chans = dt_develop_blendif_channels_for_csp(DEVELOP_BLEND_CS_RGB_SCENE);
  for(int c = 0; chans && chans[c].label; c++)
  {
    const uint32_t bits = (1u << chans[c].param_channels[0]) | (1u << chans[c].param_channels[1]);
    if(!(bp.blendif & bits)) continue;
    dt_masks_form_t *f = _new_form(DT_MASKS_PARAMETRIC);
    dt_masks_point_parametric_t *p = calloc(1, sizeof(dt_masks_point_parametric_t));
    p->blendif = bp.blendif & (bits | (bits << 16));
    memcpy(p->blendif_parameters, bp.blendif_parameters, 4 * DEVELOP_BLENDIF_SIZE * sizeof(float));
    memcpy(p->blendif_boost_factors, bp.blendif_boost_factors, DEVELOP_BLENDIF_SIZE * sizeof(float));
    p->colorspace = DEVELOP_BLEND_CS_RGB_SCENE;
    p->channel = c;
    f->points = g_list_append(NULL, p);
    dt_masks_assign_unique_name(&_s.dev, f);
    _s.dev.forms = g_list_append(_s.dev.forms, f);
    _member(chg, f->formid, DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_UNION, 1.0f);
  }
}

// whether instance `m` inverts its mask: as Immage sets it, as classic
// darktable inverted a drawn and parametric mask, or as darktable's
// conversion of an older edit leaves a group one module renders, on the
// group (migrate_legacy.c, _move_history_polarity)
static gboolean _instance_inverted(const dt_iop_module_t *m)
{
  const dt_develop_blend_params_t *bp = m->blend_params;
  if(bp->mask_combine & (DEVELOP_COMBINE_INV | DEVELOP_COMBINE_MASKS_POS)) return TRUE;
  const dt_masks_form_t *g = dt_masks_get_from_id(&_s.dev, bp->mask_id);
  const dt_masks_point_group_t *mk = g && (g->type & DT_MASKS_GROUP) ? dt_masks_group_marker(g) : NULL;
  if(mk && (mk->state & DT_MASKS_STATE_OP_INVERT)) return TRUE;
  // a ranges group inverts through its members (_apply_ranges)
  if(g && (g->type & DT_MASKS_GROUP) && g_str_has_prefix(g->name, _RANGES_PREFIX))
    for(const GList *l = g->points; l; l = g_list_next(l))
      if(!dt_masks_point_is_marker(l->data)
         && (((const dt_masks_point_group_t *)l->data)->state & DT_MASKS_STATE_INVERSE))
        return TRUE;
  // a masked custom HSL group carries the parent mask's inversion on its
  // parent-mask member (not on the color range channel group)
  if(g && (g->type & DT_MASKS_GROUP) && g_str_has_prefix(g->name, _HSL_MASK_PREFIX))
    for(const GList *l = g->points; l; l = g_list_next(l))
    {
      const dt_masks_point_group_t *pt = l->data;
      if(dt_masks_point_is_marker(pt)) continue;
      const dt_masks_form_t *child = dt_masks_get_from_id(&_s.dev, pt->formid);
      if(child && g_str_has_prefix(child->name, _CHANNELS_PREFIX)) continue;
      if(pt->state & DT_MASKS_STATE_INVERSE) return TRUE;
      if(child && (child->type & DT_MASKS_GROUP) && g_str_has_prefix(child->name, _RANGES_PREFIX))
        for(const GList *r = child->points; r; r = g_list_next(r))
          if(!dt_masks_point_is_marker(r->data)
             && (((const dt_masks_point_group_t *)r->data)->state & DT_MASKS_STATE_INVERSE))
            return TRUE;
    }
  return FALSE;
}

// the dt_dev_pixelpipe_cache_invalidate_later of every pipe the engine runs
void masks_invalidate_from(const int order, const char *why)
{
  dt_dev_pixelpipe_cache_invalidate_later(&_s.pipe, order, why);
  if(_s.ppipe_ok) dt_dev_pixelpipe_cache_invalidate_later(&_s.ppipe, order, why);
  if(_s.spipe_ok) dt_dev_pixelpipe_cache_invalidate_later(&_s.spipe, order, why);
  if(_s.drag.ok) dt_dev_pixelpipe_cache_invalidate_later(&_s.drag.pipe, order, why);
  if(_s.base.ok) dt_dev_pixelpipe_cache_invalidate_later(&_s.base.pipe, order, why);
}

// Disabled, marker-only groups carry recipe chunks in ordinary mask history/XMP.
// They render nothing, and avoid a separate metadata store drifting from history.
#define _AI_RECIPE "immage-ai-v1:"
static void _recipe_coordinates(JsonObject *o, void (*transform)(float, float, float *, float *))
{
  JsonArray *points = json_object_has_member(o, "points") ? json_object_get_array_member(o, "points") : NULL;
  if(points)
  {
    JsonArray *to = json_array_new();
    for(guint i = 0; i < json_array_get_length(points); i++)
    {
      JsonArray *point = json_array_get_array_element(points, i);
      if(!point || json_array_get_length(point) != 3) continue;
      float x, y;
      transform(json_array_get_double_element(point, 0), json_array_get_double_element(point, 1), &x, &y);
      JsonArray *v = json_array_new();
      json_array_add_double_element(v, x); json_array_add_double_element(v, y);
      json_array_add_double_element(v, json_array_get_double_element(point, 2));
      json_array_add_array_element(to, v);
    }
    json_object_set_array_member(o, "points", to);
  }
  JsonArray *box = json_object_has_member(o, "box") ? json_object_get_array_member(o, "box") : NULL;
  if(box && json_array_get_length(box) == 4)
  {
    float x0, y0, x1, y1;
    transform(json_array_get_double_element(box, 0), json_array_get_double_element(box, 1), &x0, &y0);
    transform(json_array_get_double_element(box, 2), json_array_get_double_element(box, 3), &x1, &y1);
    JsonArray *to = json_array_new();
    json_array_add_double_element(to, MIN(x0,x1)); json_array_add_double_element(to, MIN(y0,y1));
    json_array_add_double_element(to, MAX(x0,x1)); json_array_add_double_element(to, MAX(y0,y1));
    json_object_set_array_member(o, "box", to);
  }
}

static void _store_recipes(dt_masks_form_t *grp, JsonArray *shapes)
{
  for(guint k = 0; shapes && k < json_array_get_length(shapes); k++)
  {
    JsonObject *shape = json_array_get_object_element(shapes, k);
    if(!json_object_has_member(shape, "ai")) continue;
    // Copy deeply: coordinate conversion must not mutate the incoming request.
    gchar *original = json_to_string(json_object_get_member(shape, "ai"), FALSE);
    JsonNode *copy = json_from_string(original, NULL);
    g_free(original);
    if(!copy || !JSON_NODE_HOLDS_OBJECT(copy)) { if(copy) json_node_free(copy); continue; }
    _recipe_coordinates(json_node_get_object(copy), _to_input);
    gchar *json = json_to_string(copy, FALSE);
    gchar *encoded = g_base64_encode((const guchar *)json, strlen(json));
    for(guint offset = 0, chunk = 0; offset < strlen(encoded); offset += 80, chunk++)
    {
      dt_masks_form_t *f = _new_form(DT_MASKS_GROUP);
      g_snprintf(f->name, sizeof(f->name), _AI_RECIPE "%u:%u:%.80s", k + 1, chunk, encoded + offset);
      _s.dev.forms = g_list_append(_s.dev.forms, f);
      f->points = g_list_append(NULL, dt_masks_marker_new(_s.dev.forms, f, 0));
      _member(grp, f->formid, DT_MASKS_STATE_USE | DT_MASKS_STATE_DISABLE | DT_MASKS_STATE_UNION, 1.0f);
    }
    g_free(encoded); g_free(json); json_node_free(copy);
  }
}

// darktable's pixel and raster shapes, which the page knows by id alone and
// cannot make again: each one seen in a mask that was rewritten or deleted,
// and its member there (opacity, refinement, state), so an Undo that names it
// puts it back. for the open photo; its pixels stay in the sidecar as long
// (dtdata_sweep)
typedef struct _kept_t
{
  dt_masks_form_t *form;
  dt_masks_point_group_t member;
} _kept_t;
static GHashTable *_kept = NULL;
static dt_imgid_t _kept_imgid = NO_IMGID;

static void _kept_free(gpointer data)
{
  _kept_t *k = data;
  dt_masks_free_form(k->form);
  g_free(k);
}

// the pixel and raster members of the groups in `forms`, as they stand
static void _keep_members(GHashTable *forms)
{
  if(!_kept) _kept = g_hash_table_new_full(NULL, NULL, NULL, _kept_free);
  if(_kept_imgid != _s.imgid) g_hash_table_remove_all(_kept);
  _kept_imgid = _s.imgid;
  GHashTableIter it;
  gpointer key;
  g_hash_table_iter_init(&it, forms);
  while(g_hash_table_iter_next(&it, &key, NULL))
  {
    const dt_masks_form_t *gf = key;
    if(!(gf->type & DT_MASKS_GROUP)) continue;
    for(const GList *l = gf->points; l; l = g_list_next(l))
    {
      const dt_masks_point_group_t *pt = l->data;
      if(dt_masks_point_is_marker(pt)) continue;
      const dt_masks_form_t *mf = dt_masks_get_from_id(&_s.dev, pt->formid);
      if(!mf || !(mf->type & (DT_MASKS_PIXEL_FORMS | DT_MASKS_RASTER))) continue;
      _kept_t *k = g_new0(_kept_t, 1);
      k->form = dt_masks_dup_masks_form(mf);
      k->member = *pt;
      g_hash_table_replace(_kept, GINT_TO_POINTER(pt->formid), k);
    }
  }
}

// the member form `id` had, and the form in the image again if it had left
static const dt_masks_point_group_t *_kept_member(const int id)
{
  const _kept_t *k = _kept && _kept_imgid == _s.imgid ? g_hash_table_lookup(_kept, GINT_TO_POINTER(id)) : NULL;
  if(!k) return NULL;
  const dt_masks_form_t *f = dt_masks_get_from_id(&_s.dev, id);
  if(f && f->type != k->form->type) return NULL;
  if(!f) _s.dev.forms = g_list_append(_s.dev.forms, dt_masks_dup_masks_form(k->form));
  return &k->member;
}

// a mask with no adjustments has no instance whose history item would carry a
// change to it, but another mask's or module's item stored it with the shapes
// it had then, and the photo would reopen with those. darktable's own entry for
// shapes without a module takes the change. a mask the history does not hold
// yet needs none: it is stored with the first item that follows
static void _record_unused_mask(const dt_mask_id_t id)
{
  gboolean held = FALSE;
  for(const GList *h = _s.dev.history; h && !held; h = g_list_next(h))
    for(const GList *f = ((const dt_dev_history_item_t *)h->data)->forms; f && !held; f = g_list_next(f))
      held = ((const dt_masks_form_t *)f->data)->formid == id;
  dt_iop_module_t *manager = held ? dt_iop_get_module_by_op_priority(_s.dev.iop, "mask_manager", 0) : NULL;
  if(manager) dt_dev_add_masks_history_item_ext(&_s.dev, manager, FALSE, TRUE);
}

// replace the shapes of mask `name` (made when missing); each shape adds
// to the mask, or with "subtract" takes away from it. a shape that is refused
// leaves the mask as it was
gboolean masks_mask(const char *name, JsonArray *shapes, char **err)
{
  dt_masks_form_t *grp = _mask_group(name);
  // an edit made before this limit keeps its longer name
  if(!grp && strlen(name) > _MASK_NAME_BYTES)
  {
    *err = g_strdup_printf("the mask name '%s' is too long", name);
    return FALSE;
  }
  // what a refused shape goes back to: the forms and, below, the members
  GHashTable *before = g_hash_table_new(NULL, NULL);
  for(GList *l = _s.dev.forms; l; l = g_list_next(l)) g_hash_table_add(before, l->data);
  if(!grp)
  {
    grp = _new_form(DT_MASKS_GROUP);
    g_snprintf(grp->name, sizeof(grp->name), "%s%s", _MASK_PREFIX, name);
    _s.dev.forms = g_list_append(_s.dev.forms, grp);
  }
  // the old shapes go, whatever darktable made of an older edit; a mask is
  // small, and redrawing it whole keeps the client the only owner of its
  // geometry
  GHashTable *old = _mask_forms(grp);
  g_hash_table_remove(old, grp);
  // its instances, and whether each inverts it, as they had it
  GPtrArray *users = g_ptr_array_new();
  GArray *inverts = g_array_new(FALSE, FALSE, sizeof(gboolean));
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(masks_instance_group(m) != grp) continue;
    const gboolean inv = _instance_inverted(m);
    g_ptr_array_add(users, m);
    g_array_append_val(inverts, inv);
  }
  _combined_adopt(grp);
  // darktable's pixel and raster members as they stood, for the page's
  // "pixel" and "raster" shapes to take back; those of `grp` itself last
  _keep_members(old);
  {
    GHashTable *own = g_hash_table_new(NULL, NULL);
    g_hash_table_add(own, grp);
    _keep_members(own);
    g_hash_table_destroy(own);
  }
  GList *members = grp->points;
  grp->points = NULL;

  // range components are not shapes: they multiply into them
  JsonArray *ranges = json_array_new();
  gboolean ok = TRUE;
  guint drawn = 0;
  // a shape taking away before any adds takes from the whole image, as it
  // does when only ranges come first; darktable's group starts from its
  // first shape, so the whole frame goes in as that
  for(guint k = 0; shapes && k < json_array_get_length(shapes); k++)
  {
    JsonObject *o = json_array_get_object_element(shapes, k);
    const char *type = json_object_get_string_member_with_default(o, "type", "");
    if(_is_range(type)) continue;
    if(!g_strcmp0(json_object_get_string_member_with_default(o, "mode", "add"), "subtract"))
    {
      _base_shape(grp, name);
      drawn++;
    }
    break;
  }
  for(guint k = 0; ok && shapes && k < json_array_get_length(shapes); k++)
  {
    JsonObject *o = json_array_get_object_element(shapes, k);
    const char *type = json_object_get_string_member_with_default(o, "type", "");
    if(_is_range(type))
    {
      json_array_add_object_element(ranges, json_object_ref(o));
      continue;
    }
    if(!g_strcmp0(type, "object"))
    {
      // stored as pixels, unless a depth band, which stays paths
      ok = json_object_has_member(o, "pixels") && !json_object_get_null_member(o, "pixels")
           && !json_object_has_member(o, "depth")
        ? _object_pixels(grp, o, name, k, drawn == 0, err)
        : _object_shapes(grp, o, name, k, drawn == 0, err);
      drawn++;
      continue;
    }
    if(!g_strcmp0(type, "pixel") || !g_strcmp0(type, "raster"))
    {
      // darktable's form, not recreated: only its place in the group is
      const int id = (int)json_object_get_int_member_with_default(o, "id", 0);
      const dt_masks_point_group_t *was = _kept_member(id);
      if(!was)
      {
        if(err) *err = g_strdup_printf("%s mask %d is not in mask '%s'", type, id, name);
        ok = FALSE;
        break;
      }
      dt_masks_point_group_t *pt = calloc(1, sizeof(dt_masks_point_group_t));
      *pt = *was;
      pt->parentid = grp->formid;
      pt->state &= ~(DT_MASKS_STATE_UNION | DT_MASKS_STATE_INTERSECTION | DT_MASKS_STATE_DIFFERENCE
                     | DT_MASKS_STATE_EXCLUSION | DT_MASKS_STATE_SUM);
      if(drawn++ > 0)
        pt->state |= !g_strcmp0(json_object_get_string_member_with_default(o, "mode", "add"), "subtract")
          ? DT_MASKS_STATE_DIFFERENCE : DT_MASKS_STATE_UNION;
      grp->points = g_list_append(grp->points, pt);
      continue;
    }
    dt_masks_form_t *f = _shape(o, err);
    if(!f)
    {
      ok = FALSE;
      break;
    }
    g_snprintf(f->name, sizeof(f->name), "%s%s #%u", _MASK_PREFIX, name, k + 1);
    _s.dev.forms = g_list_append(_s.dev.forms, f);
    dt_masks_point_group_t *pt = calloc(1, sizeof(dt_masks_point_group_t));
    pt->formid = f->formid;
    pt->parentid = grp->formid;
    pt->state = DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE;
    if(drawn++ > 0)
      pt->state |= !g_strcmp0(json_object_get_string_member_with_default(o, "mode", "add"), "subtract")
        ? DT_MASKS_STATE_DIFFERENCE : DT_MASKS_STATE_UNION;
    pt->opacity = json_object_get_double_member_with_default(o, "opacity", 1.0);
    pt->group_opacity = 1.0f;
    grp->points = g_list_append(grp->points, pt);
  }

  if(!ok)
  {
    g_list_free_full(grp->points, free);
    grp->points = members;
    for(GList *l = _s.dev.forms; l;)
    {
      GList *next = g_list_next(l);
      dt_masks_form_t *f = l->data;
      if(!g_hash_table_contains(before, f))
      {
        _s.dev.forms = g_list_delete_link(_s.dev.forms, l);
        dt_masks_free_form(f);
      }
      l = next;
    }
    g_hash_table_destroy(before);
    g_hash_table_destroy(old);
    json_array_unref(ranges);
    g_ptr_array_free(users, TRUE);
    g_array_free(inverts, TRUE);
    return FALSE;
  }
  g_hash_table_destroy(before);
  g_list_free_full(members, free);

  // the shapes as a classic group lists them, folded as darktable converts
  // one: where the operator changes, what comes before becomes a group of
  // its own (dt_masks_group_mark_classic_runs)
  dt_masks_group_mark_classic_runs(&_s.dev.forms, grp, NULL);
  if(!dt_masks_group_marker(grp)) grp->points = g_list_prepend(grp->points, dt_masks_marker_new(_s.dev.forms, grp, 0));
  _store_recipes(grp, shapes);
  _set_ranges_group(grp, ranges);
  json_array_unref(ranges);

  // the instances using it take the new shapes and ranges into their history
  for(guint i = 0; i < users->len; i++)
  {
    dt_iop_module_t *m = g_ptr_array_index(users, i);
    const gboolean inv = g_array_index(inverts, gboolean, i);
    if(_hsl_is_op(m->op) && _hsl_tag_slot(_mask_instance_tag(m, name)) > 0)
      _hsl_refresh_mask_group(m, grp, name, inv);
    else
      _apply_ranges(m, grp, inv);
  }
  _free_unreached(old);
  for(guint i = 0; i < users->len; i++)
  {
    dt_iop_module_t *m = g_ptr_array_index(users, i);
    dt_dev_add_masks_history_item_ext(&_s.dev, m, m->enabled, TRUE);
    // a piece's cache hash takes its mask's shapes from darktable.develop
    // (imageop.c, dt_iop_commit_params), which is not this engine's
    // develop, so a reshaped mask would be served the old render
    masks_invalidate_from(m->iop_order, "mask ");
  }
  if(!users->len) _record_unused_mask(grp->formid);
  g_ptr_array_free(users, TRUE);
  g_array_free(inverts, TRUE);
  _combined_member_changed(grp, FALSE);
  session_changed(DT_DEV_PIPE_SYNCH);
  return TRUE;
}

// a combined mask's members holding an empty mask are disabled: classic's
// group folded an empty one as nothing, where a flexi group would take it
// as the whole image (masks/group.c). TRUE when that changed
static gboolean _combined_sync(dt_masks_form_t *grp)
{
  gboolean changed = FALSE;
  for(GList *p = grp->points; p; p = g_list_next(p))
  {
    dt_masks_point_group_t *pt = p->data;
    const dt_masks_form_t *f = dt_masks_point_is_marker(pt) ? NULL : dt_masks_get_from_id(&_s.dev, pt->formid);
    if(!_is_root(f)) continue;
    const int state = _has_members(f) ? pt->state & ~DT_MASKS_STATE_DISABLE : pt->state | DT_MASKS_STATE_DISABLE;
    changed |= state != pt->state;
    pt->state = state;
  }
  return changed;
}

// whether a combined mask has a member to fold
static gboolean _combined_live(const dt_masks_form_t *grp)
{
  for(const GList *p = grp->points; p; p = g_list_next(p))
  {
    const dt_masks_point_group_t *pt = p->data;
    if(!dt_masks_point_is_marker(pt) && !(pt->state & DT_MASKS_STATE_DISABLE)) return TRUE;
  }
  return FALSE;
}

// the instances combined mask `grp` drives, after its members changed:
// with `record`, into history (the group's new members with them), after
// the forms in `old` nothing uses any more go (_free_unreached). with no
// members left they are switched off, since a group without any lets them
// work on the whole image. their cachelines go: all those after
// the first instance of each one's module, not just from the instance on,
// because a new mask's instance, put after the anchor or (denoise) after
// that first instance, moves them later, and a line left at an old
// iop_order has the same hash (neither the members nor the position are in
// it). the first instance's own line stays; for color balance rgb that is
// the anchor
static void _combined_refresh(dt_masks_form_t *grp, const gboolean record, GHashTable *old)
{
  const gboolean live = _combined_live(grp);
  int order = INT_MAX;
  GPtrArray *users = g_ptr_array_new();
  GArray *write = g_array_new(FALSE, FALSE, sizeof(gboolean));
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(masks_instance_group(m) != grp) continue;
    const dt_iop_module_t *first = dt_iop_get_module_by_op_priority(_s.dev.iop, m->op, 0);
    order = MIN(order, first && first != m ? first->iop_order + 1 : m->iop_order);
    const gboolean off = !live && m->enabled;
    if(off) m->enabled = FALSE;
    if(record) _apply_ranges(m, grp, FALSE);
    const gboolean w = off || record;
    g_ptr_array_add(users, m);
    g_array_append_val(write, w);
  }
  if(old) _free_unreached(old);
  for(guint i = 0; i < users->len; i++)
  {
    dt_iop_module_t *m = g_ptr_array_index(users, i);
    if(g_array_index(write, gboolean, i)) dt_dev_add_masks_history_item_ext(&_s.dev, m, m->enabled, TRUE);
  }
  g_ptr_array_free(users, TRUE);
  g_array_free(write, TRUE);
  if(order != INT_MAX) masks_invalidate_from(order, "combine ");
}

// mask `root` reshaped, or with `removed` deleted: the combined masks
// holding it let go of it, and their instances render again. a reshape
// needs no history of their own, the mask's own instances carry the
// shapes, unless it left a member empty or filled one (_combined_sync)
static void _combined_member_changed(const dt_masks_form_t *root, const gboolean removed)
{
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    dt_masks_form_t *grp = l->data;
    if(!(grp->type & DT_MASKS_GROUP) || !g_str_has_prefix(grp->name, _COMBINED_PREFIX)) continue;
    gboolean held = FALSE;
    for(GList *p = grp->points; p;)
    {
      GList *next = g_list_next(p);
      dt_masks_point_group_t *pt = p->data;
      if(_holds_mask(pt, root))
      {
        held = TRUE;
        if(removed)
        {
          grp->points = g_list_delete_link(grp->points, p);
          free(pt);
        }
      }
      p = next;
    }
    if(!held) continue;
    const gboolean changed = _combined_sync(grp);
    _combined_refresh(grp, removed || changed, NULL);
  }
}

// replace combined mask `name`'s members (made when missing): each
// {mask, opacity 0-1, invert}. the members are the masks' own groups, which
// stay theirs; only the references go. `ranges`, the range components the
// members all have, multiply into the sum (_set_ranges_group)
gboolean masks_combine(const char *name, JsonArray *members, JsonArray *ranges, char **err)
{
  for(guint k = 0; members && k < json_array_get_length(members); k++)
  {
    JsonObject *o = json_array_get_object_element(members, k);
    const char *mask = json_object_get_string_member_with_default(o, "mask", NULL);
    if(!mask || !_mask_group(mask))
    {
      *err = g_strdup_printf("no mask '%s'", mask ? mask : "(none)");
      return FALSE;
    }
  }
  dt_masks_form_t *grp = _combined_group(name);
  if(!grp)
  {
    grp = _new_form(DT_MASKS_GROUP);
    g_snprintf(grp->name, sizeof(grp->name), "%s%s", _COMBINED_PREFIX, name);
    _s.dev.forms = g_list_append(_s.dev.forms, grp);
  }
  GHashTable *old = _mask_forms(grp);
  g_hash_table_remove(old, grp);
  g_list_free_full(grp->points, free);
  grp->points = NULL; // as in _set_ranges_group(), before the marker's id is chosen
  // the first member goes onto the fold's empty start, and the rest add to
  // it, up to 1 (masks/group.c)
  grp->points = g_list_append(NULL, dt_masks_marker_new(_s.dev.forms, grp, DT_MASKS_STATE_FLEXI_SUM));
  for(guint k = 0; members && k < json_array_get_length(members); k++)
  {
    JsonObject *o = json_array_get_object_element(members, k);
    const dt_masks_form_t *mg = _mask_group(json_object_get_string_member(o, "mask"));
    int state = DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE;
    if(json_object_get_boolean_member_with_default(o, "invert", FALSE)) state |= DT_MASKS_STATE_INVERSE;
    _member(grp, mg->formid, state, CLAMP(json_object_get_double_member_with_default(o, "opacity", 1.0), 0.0, 1.0));
  }
  _combined_sync(grp);
  _set_ranges_group(grp, ranges);
  _combined_refresh(grp, TRUE, old);
  session_changed(DT_DEV_PIPE_SYNCH);
  return TRUE;
}

// the reverse of _to_input(): an input point as a point of the shown image
static void _to_shown(const float ix, const float iy, float *x, float *y)
{
  float p[2] = { ix * _s.pipe.iwidth, iy * _s.pipe.iheight };
  session_distort(&_s.pipe, FALSE, 0, DT_DEV_TRANSFORM_DIR_ALL, p, 1);
  *x = p[0] / _s.pipe.processed_width;
  *y = p[1] / _s.pipe.processed_height;
}

// an input vector at an input point, as length (in shown pixels) and angle
// (degrees, clockwise) in the shown image
static void _to_shown_vec(const float ix, const float iy, const float dx, const float dy,
                          float *len, float *angle)
{
  float ax, ay, bx, by;
  _to_shown(ix, iy, &ax, &ay);
  _to_shown(ix + dx / _s.pipe.iwidth, iy + dy / _s.pipe.iheight, &bx, &by);
  const float vx = (bx - ax) * _s.pipe.processed_width, vy = (by - ay) * _s.pipe.processed_height;
  *len = hypotf(vx, vy);
  *angle = atan2f(vy, vx) * 180.0f / M_PI;
}

void masks_add_num(JsonBuilder *b, const char *name, const double v)
{
  json_builder_set_member_name(b, name);
  json_builder_add_double_value(b, v);
}

static void _path_points_json(JsonBuilder *b, const dt_masks_form_t *f)
{
  json_builder_set_member_name(b, "points");
  json_builder_begin_array(b);
  for(const GList *q = f->points; q; q = g_list_next(q))
  {
    const dt_masks_point_path_t *pp = q->data;
    float c[6];
    _to_shown(pp->corner[0], pp->corner[1], &c[0], &c[1]);
    _to_shown(pp->ctrl1[0], pp->ctrl1[1], &c[2], &c[3]);
    _to_shown(pp->ctrl2[0], pp->ctrl2[1], &c[4], &c[5]);
    json_builder_begin_array(b);
    for(int j = 0; j < 6; j++) json_builder_add_double_value(b, c[j]);
    json_builder_end_array(b);
  }
  json_builder_end_array(b);
}

// one shape as _shape() takes it
static void _shape_json(JsonBuilder *b, const dt_masks_form_t *f, const gboolean subtract)
{
  const float pw = _s.pipe.processed_width;
  const float imin = MIN(_s.pipe.iwidth, _s.pipe.iheight);
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "mode");
  json_builder_add_string_value(b, subtract ? "subtract" : "add");
  float x, y, len, ang;
  if(f->type & (DT_MASKS_PIXEL_FORMS | DT_MASKS_RASTER))
  {
    // darktable's own, kept whole: its pixels are in the photo's .dtdata
    // sidecar (or another module's output), so the page only lists it, and
    // masks_mask() puts the same form back. whether the sidecar entry reads is
    // not asked: that is a file read, possibly on a share
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, (f->type & DT_MASKS_RASTER) ? "raster" : "pixel");
    json_builder_set_member_name(b, "id");
    json_builder_add_int_value(b, f->formid);
    json_builder_set_member_name(b, "name");
    json_builder_add_string_value(b, f->name);
    json_builder_end_object(b);
    return;
  }
  if((f->type & DT_MASKS_ELLIPSE) && f->points)
  {
    const dt_masks_point_ellipse_t *e = f->points->data;
    const float k = e->flags & DT_MASKS_ELLIPSE_PROPORTIONAL ? 1.0f + e->border
      : 1.0f + e->border / fmaxf(1e-6f, fminf(e->radius[0], e->radius[1]));
    const float r = e->rotation * M_PI / 180.0f;
    _to_shown(e->center[0], e->center[1], &x, &y);
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "ellipse");
    masks_add_num(b, "x", x);
    masks_add_num(b, "y", y);
    _to_shown_vec(e->center[0], e->center[1], e->radius[0] * imin * cosf(r), e->radius[0] * imin * sinf(r), &len, &ang);
    masks_add_num(b, "rx", len * k / pw);
    masks_add_num(b, "angle", ang);
    _to_shown_vec(e->center[0], e->center[1], -e->radius[1] * imin * sinf(r), e->radius[1] * imin * cosf(r), &len, &ang);
    masks_add_num(b, "ry", len * k / pw);
    masks_add_num(b, "feather", 1.0f - 1.0f / k);
  }
  else if((f->type & DT_MASKS_CIRCLE) && f->points)
  {
    const dt_masks_point_circle_t *c = f->points->data;
    const float k = 1.0f + c->border / fmaxf(1e-6f, c->radius);
    _to_shown(c->center[0], c->center[1], &x, &y);
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "ellipse");
    masks_add_num(b, "x", x);
    masks_add_num(b, "y", y);
    _to_shown_vec(c->center[0], c->center[1], c->radius * imin, 0.0f, &len, &ang);
    masks_add_num(b, "rx", len * k / pw);
    masks_add_num(b, "angle", ang);
    _to_shown_vec(c->center[0], c->center[1], 0.0f, c->radius * imin, &len, &ang);
    masks_add_num(b, "ry", len * k / pw);
    masks_add_num(b, "feather", 1.0f - 1.0f / k);
  }
  else if((f->type & DT_MASKS_PATH) && f->points)
  {
    const dt_masks_point_path_t *p0 = f->points->data;
    const float b0 = p0->border[0];
    float max_b = 0.0f;
    gboolean uneven = FALSE, any_smooth = FALSE;
    for(const GList *q = f->points; q; q = g_list_next(q))
    {
      const dt_masks_point_path_t *pp = q->data;
      if(pp->state & DT_MASKS_POINT_STATE_NORMAL) any_smooth = TRUE;
      if(fabsf(pp->border[0] - b0) > 1e-5f || fabsf(pp->border[1] - b0) > 1e-5f) uneven = TRUE;
      max_b = fmaxf(max_b, fmaxf(pp->border[0], pp->border[1]));
    }
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "path");
    _path_points_json(b, f);
    if(any_smooth)
    {
      json_builder_set_member_name(b, "smooth");
      json_builder_begin_array(b);
      for(const GList *q = f->points; q; q = g_list_next(q))
      {
        const dt_masks_point_path_t *pp = q->data;
        json_builder_add_boolean_value(b, (pp->state & DT_MASKS_POINT_STATE_NORMAL) != 0);
      }
      json_builder_end_array(b);
    }
    masks_add_num(b, "feather", uneven ? max_b : b0);
    if(uneven)
    {
      json_builder_set_member_name(b, "borders");
      json_builder_begin_array(b);
      for(const GList *q = f->points; q; q = g_list_next(q))
      {
        const dt_masks_point_path_t *pp = q->data;
        json_builder_begin_array(b);
        json_builder_add_double_value(b, pp->border[0]);
        json_builder_add_double_value(b, pp->border[1]);
        json_builder_end_array(b);
      }
      json_builder_end_array(b);
    }
  }
  else if((f->type & DT_MASKS_GRADIENT) && f->points)
  {
    const dt_masks_point_gradient_t *g = f->points->data;
    const float a = (90.0f - g->rotation) * M_PI / 180.0f;
    _to_shown(g->anchor[0], g->anchor[1], &x, &y);
    _to_shown_vec(g->anchor[0], g->anchor[1], cosf(a) * 10.0f, sinf(a) * 10.0f, &len, &ang);
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "gradient");
    masks_add_num(b, "x", x);
    masks_add_num(b, "y", y);
    masks_add_num(b, "angle", ang);
    const float diag = hypotf(pw, _s.pipe.processed_height) / hypotf(_s.pipe.iwidth, _s.pipe.iheight);
    masks_add_num(b, "width", g->compression * 2.0f / diag);
    if(g->curvature != 0.0f) masks_add_num(b, "curvature", g->curvature * diag);
    // as darktable's renderer reads it: anything but linear is the soft fade
    if(g->state != DT_MASKS_GRADIENT_STATE_LINEAR)
    {
      json_builder_set_member_name(b, "fade");
      json_builder_add_string_value(b, "sigmoid");
    }
  }
  else if((f->type & DT_MASKS_BRUSH) && f->points)
  {
    const dt_masks_point_brush_t *p0 = f->points->data;
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "brush");
    _to_shown_vec(p0->corner[0], p0->corner[1], p0->border[0] * imin, 0.0f, &len, &ang);
    masks_add_num(b, "size", 2.0f * len / pw);
    masks_add_num(b, "hardness", p0->hardness);
    masks_add_num(b, "density", p0->density);
    json_builder_set_member_name(b, "points");
    json_builder_begin_array(b);
    for(const GList *l = f->points; l; l = g_list_next(l))
    {
      const dt_masks_point_brush_t *pt = l->data;
      _to_shown(pt->corner[0], pt->corner[1], &x, &y);
      json_builder_begin_array(b);
      json_builder_add_double_value(b, x);
      json_builder_add_double_value(b, y);
      json_builder_end_array(b);
    }
    json_builder_end_array(b);
  }
  json_builder_end_object(b);
}

// ------------------------------------------------------------ heal and clone
// Lightroom's Heal and Clone spots, as darktable's retouch module keeps
// them: shapes in the module's mask group, each with its source (where it
// copies from) in the shape, and its algorithm in the module's rt_forms.
// the client edits heal and clone on the whole image; what else an edit
// made in darktable holds (wavelet scales) is left as it was.
// fill and blur spots go to a second, named retouch instance: darktable
// blends a retouch module as a whole, so the blend mode, strength and color
// limit of fill and blur (retouch.c, a parametric blend) cannot be per spot
// without touching heal and clone
// each layer of fill and blur spots is an instance of its own, with its own
// blend, strength and color limit: the first is named "fill and blur" (as
// photos edited before layers have it), the others "fill and blur 2" on
#define _SPOTS_GROUP "immage spots"
#define _FILL_GROUP "immage fill spots"
#define _FILL_NAME "fill and blur"
// the name of the group a layer's color limit hangs under (only its name is
// read: _ranges_group() and _channels_group() are named after it)
#define _FILL_LIMIT "immage fill limit"

// layer k's name for `base`: the base itself for the first, numbered after
static void _layer_name(char *out, const size_t size, const char *base, const int k)
{
  if(k) g_snprintf(out, size, "%s %d", base, k + 1);
  else g_strlcpy(out, base, size);
}

// the layer whose instance the retouch pickers and range map read (main.c
// sets it from the request)
static int _retouch_layer = 0;

void masks_retouch_layer(const int layer)
{
  _retouch_layer = CLAMP(layer, 0, MASKS_FILL_LAYERS - 1);
}

// retouch's algorithm enum (retouch.c): clone 1, heal 2, blur 3, fill 4
enum { _RT_CLONE = 1, _RT_HEAL = 2, _RT_BLUR = 3, _RT_FILL = 4 };

// the retouch module's mask group, or one of ours not yet attached
static dt_masks_form_t *_spots_group(const dt_iop_module_t *m, const char *name)
{
  dt_masks_form_t *grp = m->blend_params ? dt_masks_get_from_id(&_s.dev, m->blend_params->mask_id) : NULL;
  if(grp && (grp->type & DT_MASKS_GROUP)) return grp;
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    dt_masks_form_t *f = l->data;
    if((f->type & DT_MASKS_GROUP) && !g_strcmp0(f->name, name))
      return f;
  }
  return NULL;
}

// layer k's fill and blur instance, NULL when the photo has none yet
dt_iop_module_t *masks_fill_instance(const int layer)
{
  char name[64];
  _layer_name(name, sizeof(name), _FILL_NAME, layer);
  dt_iop_module_t *m = session_find_named("retouch", name);
  return m && !g_list_find(_s.deleted, m) ? m : NULL;
}

// whether m is one of the layers' instances
gboolean masks_is_fill_instance(const dt_iop_module_t *m)
{
  for(int k = 0; m && k < MASKS_FILL_LAYERS; k++)
    if(masks_fill_instance(k) == m) return TRUE;
  return FALSE;
}

// rt_forms in the module's params: where it starts, its elements' size and
// their number, from introspection, as the struct is private to retouch.c
static uint8_t *_rt_forms(dt_iop_module_t *m, size_t *size, size_t *count)
{
  dt_introspection_field_t *f = m->so->have_introspection ? m->get_f("rt_forms") : NULL;
  if(!f || f->header.type != DT_INTROSPECTION_TYPE_ARRAY) return NULL;
  *count = f->Array.count;
  *size = f->Array.field->header.size;
  return (uint8_t *)m->params + f->header.offset;
}

// the rt_forms index of a shape, -1 when it has none; with `ours`, whether
// it is a spot the client edits on this instance: heal or clone (`fill`
// FALSE), or fill and blur, on the whole image
static int _rt_index(dt_iop_module_t *m, const size_t count, const dt_mask_id_t formid, const gboolean fill,
                     gboolean *ours, char **err)
{
  gchar field[64];
  for(size_t k = 0; k < count; k++)
  {
    double id = 0, algo = 0, scale = 0;
    g_snprintf(field, sizeof(field), "rt_forms[%zu].formid", k);
    if(!session_read_field(m, field, FALSE, &id, err)) return -1;
    if((int)id != formid) continue;
    g_snprintf(field, sizeof(field), "rt_forms[%zu].algorithm", k);
    if(!session_read_field(m, field, FALSE, &algo, err)) return -1;
    g_snprintf(field, sizeof(field), "rt_forms[%zu].scale", k);
    if(!session_read_field(m, field, FALSE, &scale, err)) return -1;
    *ours = fill ? (algo == _RT_BLUR || algo == _RT_FILL) && scale == 0
                 : (algo == _RT_CLONE || algo == _RT_HEAL) && scale == 0;
    return k;
  }
  return -1;
}

gboolean masks_retouch_scales_json(JsonBuilder *b, dt_iop_module_t *m, char **err)
{
  size_t size = 0, count = 0;
  if(!_rt_forms(m, &size, &count))
  {
    *err = g_strdup("retouch has no rt_forms");
    return FALSE;
  }
  const dt_masks_form_t *group = dt_masks_get_from_id(&_s.dev, m->blend_params->mask_id);
  for(const GList *l = group && (group->type & DT_MASKS_GROUP) ? group->points : NULL; l; l = l->next)
  {
    const dt_masks_point_group_t *point = l->data;
    const dt_masks_form_t *shape = dt_masks_get_from_id(&_s.dev, point->formid);
    if(!shape || !shape->points) continue;
    gboolean basic = FALSE;
    const int index = _rt_index(m, count, shape->formid, FALSE, &basic, err);
    if(*err) return FALSE;
    if(index < 0) continue;
    char key[64];
    double scale = 0.0;
    g_snprintf(key, sizeof(key), "rt_forms[%d].scale", index);
    if(!session_read_field(m, key, FALSE, &scale, err)) return FALSE;
    g_snprintf(key, sizeof(key), "shape_scale:%d", shape->formid);
    masks_add_num(b, key, scale);
  }
  return TRUE;
}

gboolean masks_retouch_move(dt_iop_module_t *m, const char *id, const double scale, char **err)
{
  char *end = NULL;
  const gint64 formid = g_ascii_strtoll(id, &end, 10);
  size_t size = 0, count = 0;
  if(end == id || *end || formid < 1 || formid > INT_MAX ||
     !isfinite(scale) || scale != floor(scale) || scale < 0 || scale > 16 ||
     !_rt_forms(m, &size, &count))
  {
    *err = g_strdup("invalid Retouch shape or scale");
    return FALSE;
  }
  const dt_masks_form_t *group = dt_masks_get_from_id(&_s.dev, m->blend_params->mask_id);
  for(const GList *l = group && (group->type & DT_MASKS_GROUP) ? group->points : NULL; l; l = l->next)
  {
    const dt_masks_point_group_t *point = l->data;
    if(point->formid != formid) continue;
    gboolean basic = FALSE;
    const int index = _rt_index(m, count, point->formid, FALSE, &basic, err);
    if(*err) return FALSE;
    if(index < 0) break;
    char key[64];
    g_snprintf(key, sizeof(key), "rt_forms[%d].scale", index);
    return session_write_field(m, key, scale, err);
  }
  *err = g_strdup("Retouch shape is no longer in this instance");
  return FALSE;
}

// one spot from the client, in shown-image units:
//   circle: x, y, r (radius, a fraction of the shown width)
//   brush:  points [[x, y], ...], size (diameter, a fraction of the width)
// both: sx, sy (where the center, or the first point, copies from; none
// for a fill or blur spot, which copies from nowhere), feather (0-1)
static dt_masks_form_t *_spot_shape(JsonObject *o, const gboolean fill, char **err)
{
  const char *type = json_object_get_string_member_with_default(o, "type", "circle");
  const float feather = CLAMP(json_object_get_double_member_with_default(o, "feather", 0.5), 0.0, 0.95);
  const float imin = MIN(_s.pipe.iwidth, _s.pipe.iheight);
  const float sx = json_object_get_double_member_with_default(o, "sx", 0.5);
  const float sy = json_object_get_double_member_with_default(o, "sy", 0.5);
  dt_masks_form_t *f = NULL;
  if(!g_strcmp0(type, "brush"))
  {
    JsonArray *pts = json_object_has_member(o, "points") ? json_object_get_array_member(o, "points") : NULL;
    const guint n = pts ? json_array_get_length(pts) : 0;
    if(n < 2)
    {
      *err = g_strdup("a brush spot needs two points or more");
      return NULL;
    }
    JsonArray *p0 = json_array_get_array_element(pts, 0);
    float len, ang;
    _to_input_vec(json_array_get_double_element(p0, 0), json_array_get_double_element(p0, 1),
                  json_object_get_double_member_with_default(o, "size", 0.05) / 2.0f, 0.0f, &len, &ang);
    const float border = MAX(0.0005f, len / imin);
    f = _new_form(DT_MASKS_BRUSH | (fill ? DT_MASKS_NON_CLONE : DT_MASKS_CLONE));
    for(guint k = 0; k < n; k++)
    {
      JsonArray *p = json_array_get_array_element(pts, k);
      dt_masks_point_brush_t *b = calloc(1, sizeof(dt_masks_point_brush_t));
      _to_input(json_array_get_double_element(p, 0), json_array_get_double_element(p, 1),
                &b->corner[0], &b->corner[1]);
      b->ctrl1[0] = b->ctrl2[0] = b->corner[0];
      b->ctrl1[1] = b->ctrl2[1] = b->corner[1];
      b->border[0] = b->border[1] = border;
      b->hardness = 1.0f - feather;
      b->density = 1.0f;
      b->state = DT_MASKS_POINT_STATE_NORMAL;
      f->points = g_list_append(f->points, b);
    }
  }
  else
  {
    const float x = json_object_get_double_member_with_default(o, "x", 0.5);
    const float y = json_object_get_double_member_with_default(o, "y", 0.5);
    float len, ang;
    _to_input_vec(x, y, json_object_get_double_member_with_default(o, "r", 0.02), 0.0f, &len, &ang);
    f = _new_form(DT_MASKS_CIRCLE | (fill ? DT_MASKS_NON_CLONE : DT_MASKS_CLONE));
    dt_masks_point_circle_t *c = calloc(1, sizeof(dt_masks_point_circle_t));
    _to_input(x, y, &c->center[0], &c->center[1]);
    // feathered inward, as Lightroom's: darktable's border lies outside
    c->radius = MAX(0.001f, len * (1.0f - feather) / imin);
    c->border = MAX(0.001f, len * feather / imin);
    f->points = g_list_append(f->points, c);
  }
  if(!fill) _to_input(sx, sy, &f->source[0], &f->source[1]);
  return f;
}

// the values of retouch's enums: fill modes erase 0 and color 1, blur
// types gaussian 0 and bilateral 1; blur_radius 0.1 to 200 and
// fill_brightness -1 to 1 as its parameters declare them
typedef struct { const char *name; double v; } _spot_kv_t;

static gboolean _spot_fields(dt_iop_module_t *m, const size_t k, const dt_masks_form_t *f, JsonObject *o,
                             char **err)
{
  const char *mode = json_object_get_string_member_with_default(o, "mode", "heal");
  const int algo = !g_strcmp0(mode, "clone") ? _RT_CLONE : !g_strcmp0(mode, "blur") ? _RT_BLUR
                   : !g_strcmp0(mode, "fill") ? _RT_FILL : _RT_HEAL;
  _spot_kv_t fields[12] = {
    { "formid", f->formid }, { "scale", 0 }, { "algorithm", algo }, { "distort_mode", 2 },
  };
  int n = 4;
  if(algo == _RT_BLUR)
  {
    fields[n++] = (_spot_kv_t){ "blur_type", json_object_get_int_member_with_default(o, "blur_type", 0) == 1 };
    fields[n++] = (_spot_kv_t){ "blur_radius",
      CLAMP(json_object_get_double_member_with_default(o, "blur_radius", 10.0), 0.1, 200.0) };
  }
  else if(algo == _RT_FILL)
  {
    JsonArray *rgb = json_object_has_member(o, "fill_color") ? json_object_get_array_member(o, "fill_color") : NULL;
    static const char *const channel[3] = { "fill_color[0]", "fill_color[1]", "fill_color[2]" };
    fields[n++] = (_spot_kv_t){ "fill_mode", json_object_get_int_member_with_default(o, "fill_mode", 0) == 1 };
    for(int c = 0; c < 3; c++)
      fields[n++] = (_spot_kv_t){ channel[c], rgb && json_array_get_length(rgb) == 3
                                                       ? json_array_get_double_element(rgb, c) : 0.0 };
    fields[n++] = (_spot_kv_t){ "fill_brightness",
      CLAMP(json_object_get_double_member_with_default(o, "fill_brightness", 0.0), -1.0, 1.0) };
  }
  gchar field[64];
  for(int i = 0; i < n; i++)
  {
    g_snprintf(field, sizeof(field), "rt_forms[%zu].%s", k, fields[i].name);
    if(!session_write_field(m, field, fields[i].v, err)) return FALSE;
  }
  return TRUE;
}

// One Basic spot projected into the shown image.
static gboolean _spot_json(JsonBuilder *b, dt_iop_module_t *m, const dt_masks_form_t *f,
                           const dt_masks_point_group_t *gp, const int k, const gboolean fill,
                           const int layer, char **err)
{
  const float pw = _s.pipe.processed_width;
  const float imin = MIN(_s.pipe.iwidth, _s.pipe.iheight);
  double algo = 0;
  gchar field[64];
  g_snprintf(field, sizeof(field), "rt_forms[%d].algorithm", k);
  if(!session_read_field(m, field, FALSE, &algo, err)) return FALSE;
  float x, y, len, ang;
  json_builder_begin_object(b);
  if(!fill)
  {
    json_builder_set_member_name(b, "form_id");
    json_builder_add_int_value(b, f->formid);
  }
  json_builder_set_member_name(b, "mode");
  json_builder_add_string_value(b, algo == _RT_CLONE ? "clone" : algo == _RT_BLUR ? "blur"
                                                       : algo == _RT_FILL ? "fill" : "heal");
  masks_add_num(b, "opacity", gp->opacity);
  if(!fill)
  {
    _to_shown(f->source[0], f->source[1], &x, &y);
    masks_add_num(b, "sx", x);
    masks_add_num(b, "sy", y);
  }
  else
  {
    json_builder_set_member_name(b, "layer");
    json_builder_add_int_value(b, layer);
    static const char *const names[] = { "blur_type", "blur_radius", "fill_mode", "fill_brightness" };
    for(int i = 0; i < 4; i++)
    {
      double v = 0;
      if((algo == _RT_BLUR) != (i < 2)) continue;
      g_snprintf(field, sizeof(field), "rt_forms[%d].%s", k, names[i]);
      if(!session_read_field(m, field, FALSE, &v, err)) return FALSE;
      // the enums as whole numbers, as the client takes them
      if(i == 0 || i == 2)
      {
        json_builder_set_member_name(b, names[i]);
        json_builder_add_int_value(b, (gint64)v);
      }
      else
        masks_add_num(b, names[i], v);
    }
    if(algo == _RT_FILL)
    {
      json_builder_set_member_name(b, "fill_color");
      json_builder_begin_array(b);
      for(int c = 0; c < 3; c++)
      {
        double v = 0;
        g_snprintf(field, sizeof(field), "rt_forms[%d].fill_color[%d]", k, c);
        if(!session_read_field(m, field, FALSE, &v, err)) return FALSE;
        json_builder_add_double_value(b, v);
      }
      json_builder_end_array(b);
    }
  }
  if(f->type & DT_MASKS_CIRCLE)
  {
    const dt_masks_point_circle_t *c = f->points->data;
    const float r = c->radius + c->border;
    _to_shown(c->center[0], c->center[1], &x, &y);
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "circle");
    masks_add_num(b, "x", x);
    masks_add_num(b, "y", y);
    _to_shown_vec(c->center[0], c->center[1], r * imin, 0.0f, &len, &ang);
    masks_add_num(b, "r", len / pw);
    masks_add_num(b, "feather", c->border / fmaxf(r, 1e-6f));
  }
  else if(f->type & DT_MASKS_BRUSH)
  {
    const dt_masks_point_brush_t *p0 = f->points->data;
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "brush");
    _to_shown_vec(p0->corner[0], p0->corner[1], p0->border[0] * imin, 0.0f, &len, &ang);
    masks_add_num(b, "size", 2.0f * len / pw);
    masks_add_num(b, "feather", 1.0f - p0->hardness);
    json_builder_set_member_name(b, "points");
    json_builder_begin_array(b);
    for(const GList *q = f->points; q; q = g_list_next(q))
    {
      const dt_masks_point_brush_t *pt = q->data;
      _to_shown(pt->corner[0], pt->corner[1], &x, &y);
      json_builder_begin_array(b);
      json_builder_add_double_value(b, x);
      json_builder_add_double_value(b, y);
      json_builder_end_array(b);
    }
    json_builder_end_array(b);
  }
  json_builder_end_object(b);
  return TRUE;
}

static gboolean _spot_same_geometry(JsonObject *projected, JsonObject *submitted)
{
  static const char *const fields[] = {
    "type", "sx", "sy", "x", "y", "r", "size", "points", "feather",
  };
  for(size_t i = 0; i < G_N_ELEMENTS(fields); i++)
  {
    JsonNode *before = json_object_get_member(projected, fields[i]);
    JsonNode *after = json_object_get_member(submitted, fields[i]);
    if(before != after && (!before || !after || !json_node_equal(before, after))) return FALSE;
  }
  return TRUE;
}

// instance `m` (the base retouch, or a fill and blur layer's, `layer`, when
// `fill`) with `spots` in place of the spots the client edits on it
static gboolean _spots_write(dt_iop_module_t *m, GPtrArray *spots, const gboolean fill, const int layer,
                             GHashTable *observed, char **err)
{
  size_t esize = 0, count = 0;
  uint8_t *rt = _rt_forms(m, &esize, &count);
  if(!rt)
  {
    *err = g_strdup("retouch has no rt_forms");
    return FALSE;
  }
  char group[64];
  _layer_name(group, sizeof(group), fill ? _FILL_GROUP : _SPOTS_GROUP, fill ? layer : 0);
  dt_masks_form_t *grp = _spots_group(m, group);
  if(!grp)
  {
    grp = _new_form(DT_MASKS_GROUP);
    g_strlcpy(grp->name, group, sizeof(grp->name));
    _s.dev.forms = g_list_append(_s.dev.forms, grp);
  }
  // Keep native forms and their full Retouch parameters for spots whose
  // Basic projection was retained. Only replace shapes with changed geometry.
  g_autoptr(GHashTable) submitted_by_id = g_hash_table_new(g_direct_hash, g_direct_equal);
  for(guint i = 0; !fill && i < spots->len; i++)
  {
    JsonObject *o = g_ptr_array_index(spots, i);
    const gint64 id = json_object_get_int_member_with_default(o, "form_id", 0);
    if(id > 0 && id <= INT_MAX) g_hash_table_insert(submitted_by_id, GINT_TO_POINTER(id), o);
  }
  uint8_t *kept = g_malloc0(esize * count);
  size_t nk = 0;
  GList *keep = NULL;
  for(GList *l = grp->points; l; l = g_list_next(l))
  {
    dt_masks_point_group_t *gp = l->data;
    dt_masks_form_t *f = dt_masks_get_from_id(&_s.dev, gp->formid);
    gboolean ours = TRUE;
    const int k = f ? _rt_index(m, count, gp->formid, fill, &ours, err) : -1;
    // darktable's ellipse and path spots are not the client's to edit
    ours = ours && f && (f->type & (DT_MASKS_CIRCLE | DT_MASKS_BRUSH));
    JsonObject *submitted = g_hash_table_lookup(submitted_by_id, GINT_TO_POINTER(gp->formid));
    if(k >= 0 && ours && submitted && !*err)
    {
      g_autoptr(JsonBuilder) builder = json_builder_new();
      if(_spot_json(builder, m, f, gp, k, FALSE, 0, err))
      {
        g_autoptr(JsonNode) projected = json_builder_get_root(builder);
        JsonObject *before = json_node_get_object(projected);
        if(!_spot_same_geometry(before, submitted))
        {
          dt_masks_form_t *replacement = _spot_shape(submitted, FALSE, err);
          if(replacement)
          {
            replacement->formid = f->formid;
            g_strlcpy(replacement->name, f->name, sizeof(replacement->name));
            g_list_find(_s.dev.forms, f)->data = replacement;
            dt_masks_free_form(f);
          }
        }
        const char *mode = json_object_get_string_member_with_default(submitted, "mode", "heal");
        if(!*err && g_strcmp0(mode, json_object_get_string_member(before, "mode")))
        {
          char field[64];
          g_snprintf(field, sizeof(field), "rt_forms[%d].algorithm", k);
          session_write_field(m, field, !g_strcmp0(mode, "clone") ? _RT_CLONE : _RT_HEAL, err);
        }
        gp->opacity = CLAMP(json_object_get_double_member_with_default(submitted, "opacity", 1.0), 0.0, 1.0);
        ours = FALSE;
      }
    }
    // A Basic write can omit a form that entered scale zero after its
    // projection was read. Only an observed form can be deleted by omission.
    if(!submitted && observed && !g_hash_table_contains(observed, GINT_TO_POINTER(gp->formid)))
      ours = FALSE;
    if(k >= 0 && !ours && submitted) g_ptr_array_remove(spots, submitted);
    if(*err)
    {
      g_free(kept);
      g_list_free(keep);
      return FALSE;
    }
    if(k >= 0 && !ours && nk < count)
    {
      memcpy(kept + nk++ * esize, rt + k * esize, esize);
      keep = g_list_append(keep, gp);
      continue;
    }
    if(f)
    {
      _s.dev.forms = g_list_remove(_s.dev.forms, f);
      dt_masks_free_form(f);
    }
    free(gp);
  }
  g_list_free(grp->points);
  grp->points = keep;
  memset(rt, 0, esize * count);
  memcpy(rt, kept, esize * nk);
  g_free(kept);

  const guint n = MIN(spots->len, count - nk);
  for(guint k = 0; k < n; k++)
  {
    JsonObject *o = g_ptr_array_index(spots, k);
    dt_masks_form_t *f = _spot_shape(o, fill, err);
    if(!f) return FALSE;
    const gint64 id = json_object_get_int_member_with_default(o, "form_id", 0);
    if(!fill && id > 0 && id <= INT_MAX && !_form_id_taken(id)) f->formid = id;
    g_snprintf(f->name, sizeof(f->name), fill ? "immage fill #%u" : "immage spot #%u", k + 1);
    _s.dev.forms = g_list_append(_s.dev.forms, f);
    dt_masks_point_group_t *gp = calloc(1, sizeof(dt_masks_point_group_t));
    gp->formid = f->formid;
    gp->parentid = grp->formid;
    gp->state = DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE;
    if(grp->points) gp->state |= DT_MASKS_STATE_UNION;
    gp->opacity = CLAMP(json_object_get_double_member_with_default(o, "opacity", 1.0), 0.0, 1.0);
    grp->points = g_list_append(grp->points, gp);
    if(!_spot_fields(m, nk + k, f, o, err)) return FALSE;
  }
  m->blend_params->mask_id = grp->formid;
  m->enabled = grp->points != NULL;
  dt_dev_add_masks_history_item_ext(&_s.dev, m, m->enabled, TRUE);
  // the piece's cache hash misses the shapes, as a mask's does (see masks_mask())
  masks_invalidate_from(m->iop_order, "spots ");
  return TRUE;
}

// a layer's fill and blur instance, made (off) when the photo has none:
// blending as the color change it is made for (chromaticity, which keeps
// the photo's lightness and texture), whole strength, no color limit
static dt_iop_module_t *_fill_make(const int layer, char **err)
{
  dt_iop_module_t *m = masks_fill_instance(layer);
  if(m) return m;
  char name[64];
  _layer_name(name, sizeof(name), _FILL_NAME, layer);
  m = masks_named_instance("retouch", name, FALSE, err);
  if(!m) return NULL;
  // not the base instance's shapes and blend, which duplicating copies
  memcpy(m->blend_params, m->default_blendop_params, sizeof(dt_develop_blend_params_t));
  dt_develop_blend_params_t *bp = m->blend_params;
  bp->blend_cst = DEVELOP_BLEND_CS_RGB_SCENE;
  bp->blend_mode = DEVELOP_BLEND_CHROMATICITY;
  bp->opacity = 100.0f;
  bp->mask_mode = DEVELOP_MASK_ENABLED | DEVELOP_MASK_FLEXI;
  return m;
}

gboolean masks_spots_set(JsonArray *spots, JsonArray *observed_form_ids, char **err)
{
  dt_iop_module_t *m = session_module("retouch", err);
  if(!m) return FALSE;
  // heal and clone stay on the base instance, fill and blur go to their
  // layer's. a layer with none left is written empty, which turns it off
  GPtrArray *plain = g_ptr_array_new(), *fills[MASKS_FILL_LAYERS];
  for(int l = 0; l < MASKS_FILL_LAYERS; l++) fills[l] = g_ptr_array_new();
  for(guint k = 0; k < json_array_get_length(spots); k++)
  {
    JsonObject *o = json_array_get_object_element(spots, k);
    const char *mode = json_object_get_string_member_with_default(o, "mode", "heal");
    const int layer = CLAMP(json_object_get_int_member_with_default(o, "layer", 0), 0, MASKS_FILL_LAYERS - 1);
    g_ptr_array_add(!g_strcmp0(mode, "fill") || !g_strcmp0(mode, "blur") ? fills[layer] : plain, o);
  }
  g_autoptr(GHashTable) observed = NULL;
  if(observed_form_ids)
  {
    observed = g_hash_table_new(g_direct_hash, g_direct_equal);
    for(guint i = 0; i < json_array_get_length(observed_form_ids); i++)
    {
      const gint64 id = json_array_get_int_element(observed_form_ids, i);
      if(id > 0 && id <= INT_MAX) g_hash_table_add(observed, GINT_TO_POINTER(id));
    }
  }
  gboolean ok = TRUE;
  // a photo with fill and blur spots only needs no heal instance of its own
  if(plain->len || _spots_group(m, _SPOTS_GROUP))
    ok = _spots_write(m, plain, FALSE, 0, observed, err);
  for(int l = 0; ok && l < MASKS_FILL_LAYERS; l++)
  {
    dt_iop_module_t *fm = fills[l]->len ? _fill_make(l, err) : masks_fill_instance(l);
    if(fills[l]->len && !fm) ok = FALSE;
    else if(fm) ok = _spots_write(fm, fills[l], TRUE, l, NULL, err);
  }
  g_ptr_array_free(plain, TRUE);
  for(int l = 0; l < MASKS_FILL_LAYERS; l++) g_ptr_array_free(fills[l], TRUE);
  if(!ok) return FALSE;
  session_changed(DT_DEV_PIPE_SYNCH);
  return TRUE;
}

// one instance's spots as _spot_shape() takes them, those it holds of the
// client's kind; fill and blur ones with their layer
static gboolean _spots_list(JsonBuilder *b, dt_iop_module_t *m, const gboolean fill, const int layer,
                            char **err)
{
  size_t esize = 0, count = 0;
  if(!_rt_forms(m, &esize, &count))
  {
    *err = g_strdup("retouch has no rt_forms");
    return FALSE;
  }
  const dt_masks_form_t *grp = m->blend_params ? dt_masks_get_from_id(&_s.dev, m->blend_params->mask_id) : NULL;
  for(const GList *l = grp && (grp->type & DT_MASKS_GROUP) ? grp->points : NULL; l; l = g_list_next(l))
  {
    const dt_masks_point_group_t *gp = l->data;
    const dt_masks_form_t *f = dt_masks_get_from_id(&_s.dev, gp->formid);
    if(!f || !f->points || !(f->type & (DT_MASKS_CIRCLE | DT_MASKS_BRUSH))) continue;
    gboolean ours = FALSE;
    const int k = _rt_index(m, count, f->formid, fill, &ours, err);
    if(*err) return FALSE;
    if(k < 0 || !ours) continue;
    if(!_spot_json(b, m, f, gp, k, fill, layer, err)) return FALSE;
  }
  return TRUE;
}

// a layer's settings, which its spots share: how it blends, how much, and
// the color range it is limited to (the ranges group under its _FILL_LIMIT
// name, read as a mask's are); defaults for a layer with no instance
static void _fill_json(JsonBuilder *b, const dt_iop_module_t *m, const int layer)
{
  json_builder_begin_object(b);
  if(!m)
  {
    json_builder_set_member_name(b, "blend");
    json_builder_add_string_value(b, "chromaticity");
    masks_add_num(b, "opacity", 100.0);
    json_builder_set_member_name(b, "ranges");
    json_builder_begin_array(b);
    json_builder_end_array(b);
    json_builder_end_object(b);
    return;
  }
  const dt_develop_blend_params_t *bp = m->blend_params;
  const uint32_t mode = bp->blend_mode & DEVELOP_BLEND_MODE_MASK;
  json_builder_set_member_name(b, "blend");
  json_builder_add_string_value(b, mode == DEVELOP_BLEND_CHROMATICITY ? "chromaticity"
                                   : mode == (m->default_blendop_params->blend_mode & DEVELOP_BLEND_MODE_MASK)
                                     ? "normal" : "other");
  masks_add_num(b, "opacity", bp->mask_mode == DEVELOP_MASK_DISABLED ? 100.0f : bp->opacity);
  json_builder_set_member_name(b, "ranges");
  json_builder_begin_array(b);
  dt_masks_form_t root = { 0 };
  _layer_name(root.name, sizeof(root.name), _FILL_LIMIT, layer);
  const dt_masks_form_t *chg = _channels_group(&root);
  GPtrArray *chans = g_ptr_array_new();
  for(const GList *l = chg ? chg->points : NULL; l; l = g_list_next(l))
  {
    const dt_masks_point_group_t *pt = l->data;
    const dt_masks_form_t *f = dt_masks_point_is_marker(pt) ? NULL : dt_masks_get_from_id(&_s.dev, pt->formid);
    if(f && (f->type & DT_MASKS_PARAMETRIC)) g_ptr_array_add(chans, (gpointer)f);
  }
  _channels_json(b, chans);
  g_ptr_array_free(chans, TRUE);
  json_builder_end_array(b);
  json_builder_end_object(b);
}

// the spots as _spot_shape() takes them, and whether the module is on: heal
// and clone first, then fill and blur by layer, the order masks_spots_set()
// takes; and each layer's settings, up to the last layer with an instance
gboolean masks_spots_json(JsonBuilder *b, char **err)
{
  dt_iop_module_t *m = session_module("retouch", err);
  if(!m) return FALSE;
  dt_iop_module_t *fm[MASKS_FILL_LAYERS];
  int layers = 0;
  gboolean on = m->enabled;
  for(int l = 0; l < MASKS_FILL_LAYERS; l++)
  {
    fm[l] = masks_fill_instance(l);
    if(fm[l]) layers = l + 1;
    on |= fm[l] && fm[l]->enabled;
  }
  json_builder_set_member_name(b, "enabled");
  json_builder_add_boolean_value(b, on);
  json_builder_set_member_name(b, "spots");
  json_builder_begin_array(b);
  if(!_spots_list(b, m, FALSE, 0, err)) return FALSE;
  for(int l = 0; l < layers; l++)
    if(fm[l] && !_spots_list(b, fm[l], TRUE, l, err)) return FALSE;
  json_builder_end_array(b);
  json_builder_set_member_name(b, "layers");
  json_builder_begin_array(b);
  for(int l = 0; l < layers; l++) _fill_json(b, fm[l], l);
  json_builder_end_array(b);
  return TRUE;
}

// a fill and blur layer's settings (`layer`, from 0), those given: `blend`
// ("chromaticity" or "normal"), `opacity` (0-100, its blend strength) and
// `ranges` (the color limit, as a mask's; empty for none). its instance is
// made, off, when the photo has none
gboolean masks_fill_set(JsonObject *req, JsonBuilder *b, char **err)
{
  const int layer = CLAMP(json_object_get_int_member_with_default(req, "layer", 0), 0, MASKS_FILL_LAYERS - 1);
  const char *blend = json_object_get_string_member_with_default(req, "blend", NULL);
  if(blend && g_strcmp0(blend, "chromaticity") && g_strcmp0(blend, "normal"))
  {
    *err = g_strdup_printf("no fill blend '%s'", blend);
    return FALSE;
  }
  dt_iop_module_t *m = _fill_make(layer, err);
  if(!m) return FALSE;
  dt_develop_blend_params_t *bp = m->blend_params;
  if(blend)
    bp->blend_mode = !g_strcmp0(blend, "chromaticity") ? DEVELOP_BLEND_CHROMATICITY
                                                       : m->default_blendop_params->blend_mode;
  if(json_object_has_member(req, "opacity"))
    bp->opacity = CLAMP(json_object_get_double_member(req, "opacity"), 0.0, 100.0);
  JsonNode *rn = json_object_get_member(req, "ranges");
  if(rn && JSON_NODE_HOLDS_ARRAY(rn))
  {
    dt_masks_form_t root = { 0 };
    _layer_name(root.name, sizeof(root.name), _FILL_LIMIT, layer);
    GHashTable *old = _mask_forms(&root);
    _set_ranges_group(&root, json_node_get_array(rn));
    const dt_masks_form_t *ranges = _ranges_group(&root);
    // as _apply_ranges() sets an instance, but in blend_mask_id, which a
    // module with no masks of its own keeps apart from its shapes
    bp->blend_cst = DEVELOP_BLEND_CS_RGB_SCENE;
    bp->blendif = 0;
    memset(bp->blendif_parameters, 0, sizeof(bp->blendif_parameters));
    memset(bp->blendif_boost_factors, 0, sizeof(bp->blendif_boost_factors));
    bp->mask_mode = DEVELOP_MASK_ENABLED | DEVELOP_MASK_FLEXI;
    dt_develop_blend_set_mask_group_id(m, bp, ranges ? ranges->formid : NO_MASKID);
    _free_unreached(old);
  }
  dt_dev_add_masks_history_item_ext(&_s.dev, m, m->enabled, TRUE);
  masks_invalidate_from(m->iop_order, "fill ");
  session_changed(DT_DEV_PIPE_SYNCH);
  json_builder_set_member_name(b, "fill");
  _fill_json(b, m, layer);
  return TRUE;
}

// one instance off and on again, shapes kept; whether anything changed
static gboolean _spots_enable_one(dt_iop_module_t *m, const char *group, const gboolean on)
{
  const dt_masks_form_t *grp = _spots_group(m, group);
  const gboolean want = on && grp && grp->points;
  if(m->enabled == want) return FALSE;
  m->enabled = want;
  dt_dev_add_history_item_ext(&_s.dev, m, m->enabled, TRUE);
  return TRUE;
}

// the retouch instances off and on again, shapes kept (the Before view)
gboolean masks_spots_enable(const gboolean on, char **err)
{
  dt_iop_module_t *m = session_module("retouch", err);
  if(!m) return FALSE;
  gboolean changed = _spots_enable_one(m, _SPOTS_GROUP, on);
  for(int l = 0; l < MASKS_FILL_LAYERS; l++)
  {
    dt_iop_module_t *fm = masks_fill_instance(l);
    char group[64];
    _layer_name(group, sizeof(group), _FILL_GROUP, l);
    if(fm) changed |= _spots_enable_one(fm, group, on);
  }
  if(changed) session_changed(DT_DEV_PIPE_TOP_CHANGED);
  return TRUE;
}

// ------------------------------------------------------------ custom HSL
// custom picked colors in HSL (global "immage hsl <k>" or per-mask
// "<mask>#hsl<k>"), each backed by a parametric-masked colorbalancergb
// instance and an optional colorharmonizer instance when uniformity > 0

static int _hsl_stage_layer = 0;
static gchar *_hsl_stage_mask = NULL;

void masks_hsl_stage(const char *mask, const int layer)
{
  g_free(_hsl_stage_mask);
  _hsl_stage_mask = mask && mask[0] ? g_strdup(mask) : NULL;
  _hsl_stage_layer = MAX(0, layer);
}

static dt_iop_module_t *_hsl_find_instance(const char *op, const char *mask, const int slot,
                                           const gboolean include_deleted)
{
  char target[128];
  if(mask) g_snprintf(target, sizeof(target), "%s#hsl%d", mask, slot);
  else g_snprintf(target, sizeof(target), "%s%d", _HSL_PREFIX, slot);
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(!include_deleted && g_list_find(_s.deleted, m)) continue;
    if(!g_strcmp0(m->op, op) && m->multi_name_hand_edited && !g_strcmp0(m->multi_name, target))
      return m;
  }
  return NULL;
}

static dt_iop_module_t *_hsl_get_or_make(const char *op, const char *mask, const int slot, char **err)
{
  char name[128];
  if(mask) g_snprintf(name, sizeof(name), "%s#hsl%d", mask, slot);
  else g_snprintf(name, sizeof(name), "%s%d", _HSL_PREFIX, slot);
  dt_iop_module_t *m = masks_named_instance(op, name, mask != NULL, err);
  if(!m) return NULL;
  GList *gone = g_list_find(_s.deleted, m);
  if(gone)
  {
    _s.deleted = g_list_delete_link(_s.deleted, gone);
    memcpy(m->params, m->default_params, m->params_size);
    if(m->blend_params)
      memcpy(m->blend_params, m->default_blendop_params, sizeof(dt_develop_blend_params_t));
    m->enabled = FALSE;
  }
  return m;
}

// whether a disabled global custom HSL instance still holds active settings
// (hidden, bwMode-disabled, or neutral with a range) so _prune_off keeps it
gboolean masks_holds_hsl_settings(const char *op, const char *multi_name)
{
  if(!_hsl_is_op(op) || !multi_name || !g_str_has_prefix(multi_name, _HSL_PREFIX)) return FALSE;
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    if(g_list_find(_s.deleted, m)) continue;
    if(m->enabled || g_strcmp0(m->op, op) || !m->multi_name_hand_edited || g_strcmp0(m->multi_name, multi_name))
      continue;
    if(_hsl_global_slot(m) > 0 && m->blend_params && (m->blend_params->mask_mode & DEVELOP_MASK_ENABLED))
      return TRUE;
  }
  return FALSE;
}

// populate or clear channel group `cname` from a single range object or array
static dt_masks_form_t *_hsl_set_channels(const char *cname, JsonNode *range_node)
{
  dt_develop_blend_params_t bp = { 0 };
  if(range_node && !JSON_NODE_HOLDS_NULL(range_node))
  {
    if(JSON_NODE_HOLDS_ARRAY(range_node))
      _ranges_into(&bp, json_node_get_array(range_node));
    else if(JSON_NODE_HOLDS_OBJECT(range_node))
    {
      JsonArray *arr = json_array_new();
      json_array_add_element(arr, json_node_copy(range_node));
      _ranges_into(&bp, arr);
      json_array_unref(arr);
    }
  }
  dt_masks_form_t *chg = _group_named(cname);
  if(!bp.blendif)
  {
    if(chg)
    {
      g_list_free_full(chg->points, free);
      chg->points = NULL;
      chg->name[0] = '\0';
    }
    return NULL;
  }
  if(!chg)
  {
    chg = _new_form(DT_MASKS_GROUP);
    g_strlcpy(chg->name, cname, sizeof(chg->name));
    _s.dev.forms = g_list_append(_s.dev.forms, chg);
  }
  g_list_free_full(chg->points, free);
  chg->points = NULL;
  chg->points = g_list_append(NULL, dt_masks_marker_new(_s.dev.forms, chg, DT_MASKS_STATE_FLEXI_PRODUCT));
  const dt_iop_gui_blendif_channel_t *chans = dt_develop_blendif_channels_for_csp(DEVELOP_BLEND_CS_RGB_SCENE);
  for(int c = 0; chans && chans[c].label; c++)
  {
    const uint32_t bits = (1u << chans[c].param_channels[0]) | (1u << chans[c].param_channels[1]);
    if(!(bp.blendif & bits)) continue;
    dt_masks_form_t *f = _new_form(DT_MASKS_PARAMETRIC);
    dt_masks_point_parametric_t *p = calloc(1, sizeof(dt_masks_point_parametric_t));
    p->blendif = bp.blendif & (bits | (bits << 16));
    memcpy(p->blendif_parameters, bp.blendif_parameters, 4 * DEVELOP_BLENDIF_SIZE * sizeof(float));
    memcpy(p->blendif_boost_factors, bp.blendif_boost_factors, DEVELOP_BLENDIF_SIZE * sizeof(float));
    p->colorspace = DEVELOP_BLEND_CS_RGB_SCENE;
    p->channel = c;
    f->points = g_list_append(NULL, p);
    dt_masks_assign_unique_name(&_s.dev, f);
    _s.dev.forms = g_list_append(_s.dev.forms, f);
    _member(chg, f->formid, DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_UNION, 1.0f);
  }
  return chg;
}

static void _hsl_refresh_mask_group(dt_iop_module_t *m, dt_masks_form_t *root, const char *mask_name,
                                    const gboolean invert)
{
  const int slot = _hsl_tag_slot(_mask_instance_tag(m, mask_name));
  if(slot <= 0 || !m->blend_params) return;
  char gname[sizeof(root->name)], cname[sizeof(root->name)];
  g_snprintf(gname, sizeof(gname), "%s%s#%d", _HSL_MASK_PREFIX, root->name, slot);
  g_snprintf(cname, sizeof(cname), "%s%s%s#%d", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, mask_name, slot);
  dt_masks_form_t *grp = _group_named(gname);
  dt_masks_form_t *chg = _group_named(cname);
  if(!grp)
  {
    grp = _new_form(DT_MASKS_GROUP);
    g_strlcpy(grp->name, gname, sizeof(grp->name));
    _s.dev.forms = g_list_append(_s.dev.forms, grp);
  }
  g_list_free_full(grp->points, free);
  grp->points = NULL;
  grp->points = g_list_append(NULL, dt_masks_marker_new(_s.dev.forms, grp, DT_MASKS_STATE_FLEXI_PRODUCT));
  dt_masks_form_t *mranges = _ranges_group(root);
  int pstate = DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_UNION;
  if(mranges)
  {
    if(invert && !_channels_group(root)) pstate |= DT_MASKS_STATE_INVERSE;
    _member(grp, mranges->formid, pstate, 1.0f);
  }
  else
  {
    if(invert) pstate |= DT_MASKS_STATE_INVERSE;
    _member(grp, root->formid, pstate, 1.0f);
  }
  if(chg && _has_members(chg))
    _member(grp, chg->formid, DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_UNION, 1.0f);
  dt_develop_blend_params_t *bp = m->blend_params;
  bp->blend_cst = DEVELOP_BLEND_CS_RGB_SCENE;
  bp->blendif = 0;
  memset(bp->blendif_parameters, 0, sizeof(bp->blendif_parameters));
  memset(bp->blendif_boost_factors, 0, sizeof(bp->blendif_boost_factors));
  bp->mask_mode = DEVELOP_MASK_ENABLED | DEVELOP_MASK_FLEXI;
  bp->mask_id = grp->formid;
  bp->mask_combine &= ~(DEVELOP_COMBINE_INV | DEVELOP_COMBINE_MASKS_POS | DEVELOP_COMBINE_INCL);
}

static void _hsl_parent_blend_props(const dt_masks_form_t *root, const char *mask_name,
                                    gboolean *invert, float *opacity, float *feather,
                                    float *blur, float *detail, float *contrast)
{
  *invert = FALSE;
  *opacity = 100.0f;
  *feather = 0.0f;
  *blur = 0.0f;
  *detail = 0.0f;
  *contrast = 0.0f;
  const dt_iop_module_t *best = NULL;
  int best_rank = 0;
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    if(g_list_find(_s.deleted, m)) continue;
    const char *tag = _mask_instance_tag(m, mask_name);
    if(!tag || masks_instance_group(m) != root || !m->blend_params) continue;
    const gboolean is_hsl = _hsl_is_op(m->op) && _hsl_tag_slot(tag) > 0;
    const int rank = (!is_hsl && m->enabled) ? 4 : !is_hsl ? 3 : m->enabled ? 2 : 1;
    if(rank > best_rank)
    {
      best = m;
      best_rank = rank;
    }
  }
  if(best && best->blend_params)
  {
    *invert = _instance_inverted(best);
    *opacity = best->blend_params->opacity;
    *feather = best->blend_params->feathering_radius;
    *blur = best->blend_params->blur_radius;
    *detail = best->blend_params->details;
    *contrast = best->blend_params->contrast;
  }
}

static void _hsl_collect_channels(const dt_masks_form_t *chg, GPtrArray *chans)
{
  for(const GList *l = chg ? chg->points : NULL; l; l = g_list_next(l))
  {
    const dt_masks_point_group_t *pt = l->data;
    if(dt_masks_point_is_marker(pt)) continue;
    const dt_masks_form_t *f = dt_masks_get_from_id(&_s.dev, pt->formid);
    if(f && (f->type & DT_MASKS_PARAMETRIC)) g_ptr_array_add(chans, (gpointer)f);
  }
}

typedef struct { int slot; dt_iop_module_t *cb; } _hsl_slot_t;

static int _hsl_slot_cmp(const void *a, const void *b)
{
  return ((const _hsl_slot_t *)a)->slot - ((const _hsl_slot_t *)b)->slot;
}

gboolean masks_hsl_custom_json(const char *mask, JsonBuilder *b, char **err)
{
  GArray *slots = g_array_new(FALSE, FALSE, sizeof(_hsl_slot_t));
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(g_list_find(_s.deleted, m) || g_strcmp0(m->op, "colorbalancergb")) continue;
    int slot = 0;
    if(mask)
      slot = _hsl_tag_slot(_mask_instance_tag(m, mask));
    else
      slot = _hsl_global_slot(m);
    if(slot <= 0) continue;
    if(!m->blend_params || !(m->blend_params->mask_mode & DEVELOP_MASK_ENABLED))
    {
      // an unmasked disabled leftover with default params is not a live slot
      if(!m->enabled && !memcmp(m->params, m->default_params, m->params_size)) continue;
    }
    _hsl_slot_t entry = { .slot = slot, .cb = m };
    g_array_append_val(slots, entry);
  }
  g_array_sort(slots, _hsl_slot_cmp);
  json_builder_begin_array(b);
  for(guint i = 0; i < slots->len; i++)
  {
    const _hsl_slot_t *s = &g_array_index(slots, _hsl_slot_t, i);
    dt_iop_module_t *cb = s->cb;
    dt_iop_module_t *ch = _hsl_find_instance("colorharmonizer", mask, s->slot, FALSE);
    double hue_angle = 0.0, sat_g = 0.0, bril_g = 0.0, fulcrum = 0.1845, contrast = 0.0;
    if(!session_read_field(cb, "hue_angle", FALSE, &hue_angle, err)
       || !session_read_field(cb, "saturation_global", FALSE, &sat_g, err)
       || !session_read_field(cb, "brilliance_global", FALSE, &bril_g, err)
       || !session_read_field(cb, "grey_fulcrum", FALSE, &fulcrum, err)
       || !session_read_field(cb, "contrast", FALSE, &contrast, err))
    {
      g_array_free(slots, TRUE);
      return FALSE;
    }
    const double hue = hue_angle / 0.3;
    const double sat = sat_g * 100.0;
    const double light = bril_g * 100.0;
    double unif = 0.0;
    double ucs_hue = -1.0;
    if(ch)
    {
      double pull = 0.0, ah = 0.0;
      if(!session_read_field(ch, "pull_strength", FALSE, &pull, err)
         || !session_read_field(ch, "anchor_hue", FALSE, &ah, err))
      {
        g_array_free(slots, TRUE);
        return FALSE;
      }
      unif = CLAMP(pull * 100.0, 0.0, 100.0);
      ucs_hue = ah;
    }
    else if(contrast < -1e-6)
      unif = CLAMP((-contrast / 0.35) * 100.0, 0.0, 100.0);

    // read the slot's parametric range from its channels group
    char cname[128];
    if(mask) g_snprintf(cname, sizeof(cname), "%s%s%s#%d", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, mask, s->slot);
    else g_snprintf(cname, sizeof(cname), "%s%s%d", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, s->slot);
    const dt_masks_form_t *chg = _group_named(cname);
    GPtrArray *chans = g_ptr_array_new();
    if(chg)
      _hsl_collect_channels(chg, chans);
    else if(cb->blend_params && dt_is_valid_maskid(cb->blend_params->mask_id))
    {
      const dt_masks_form_t *top = dt_masks_get_from_id(&_s.dev, cb->blend_params->mask_id);
      if(top && (top->type & DT_MASKS_GROUP))
      {
        _hsl_collect_channels(top, chans);
        for(const GList *p = top->points; p && !chans->len; p = g_list_next(p))
        {
          const dt_masks_point_group_t *pt = p->data;
          if(dt_masks_point_is_marker(pt)) continue;
          const dt_masks_form_t *sub = dt_masks_get_from_id(&_s.dev, pt->formid);
          if(sub && g_str_has_prefix(sub->name, _CHANNELS_PREFIX)) _hsl_collect_channels(sub, chans);
        }
      }
    }
    JsonNode *range_node = NULL;
    if(chans->len)
    {
      JsonBuilder *tb = json_builder_new();
      json_builder_begin_array(tb);
      _channels_json(tb, chans);
      json_builder_end_array(tb);
      JsonNode *root_node = json_builder_get_root(tb);
      JsonArray *arr = json_node_get_array(root_node);
      if(arr && json_array_get_length(arr) > 0)
        range_node = json_node_copy(json_array_get_element(arr, 0));
      json_node_free(root_node);
      g_object_unref(tb);
    }
    g_ptr_array_free(chans, TRUE);

    if(ucs_hue < 0.0)
    {
      if(range_node && JSON_NODE_HOLDS_OBJECT(range_node)
         && json_object_has_member(json_node_get_object(range_node), "hue"))
        ucs_hue = json_object_get_double_member(json_node_get_object(range_node), "hue");
      else
        ucs_hue = 0.0;
    }

    const gboolean has_adj = fabs(hue) > 1e-4 || fabs(sat) > 1e-4 || fabs(light) > 1e-4 || unif > 1e-4;
    const gboolean hidden = has_adj && !cb->enabled;

    json_builder_begin_object(b);
    json_builder_set_member_name(b, "id");
    json_builder_add_int_value(b, s->slot);
    masks_add_num(b, "ucsHue", ucs_hue);
    masks_add_num(b, "fulcrum", fulcrum);
    masks_add_num(b, "hue", hue);
    masks_add_num(b, "saturation", sat);
    masks_add_num(b, "lightness", light);
    masks_add_num(b, "uniformity", unif);
    json_builder_set_member_name(b, "hidden");
    json_builder_add_boolean_value(b, hidden);
    json_builder_set_member_name(b, "range");
    if(range_node)
      json_builder_add_value(b, range_node);
    else
      json_builder_add_null_value(b);
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  g_array_free(slots, TRUE);
  return TRUE;
}

static void _hsl_retire_instance(dt_iop_module_t *m)
{
  memcpy(m->params, m->default_params, m->params_size);
  if(m->blend_params)
  {
    memcpy(m->blend_params, m->default_blendop_params, sizeof(dt_develop_blend_params_t));
    m->blend_params->mask_mode = DEVELOP_MASK_DISABLED;
    m->blend_params->mask_id = 0;
  }
  m->enabled = FALSE;
  if(!g_list_find(_s.deleted, m)) _s.deleted = g_list_prepend(_s.deleted, m);
}

gboolean masks_hsl_custom_set(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *mask = json_object_has_member(req, "mask") && !json_object_get_null_member(req, "mask")
    ? json_object_get_string_member(req, "mask") : NULL;
  const gboolean bw_mode = json_object_get_boolean_member_with_default(req, "bwMode", FALSE);
  dt_masks_form_t *root = NULL;
  if(mask)
  {
    root = _mask_group(mask);
    if(!root)
    {
      *err = g_strdup_printf("no mask '%s'", mask);
      return FALSE;
    }
  }

  // bwMode-only toggle on existing global custom HSL instances
  if(!json_object_has_member(req, "colors"))
  {
    if(!mask && json_object_has_member(req, "bwMode"))
    {
      int earliest = INT_MAX;
      for(GList *l = _s.dev.iop; l; l = g_list_next(l))
      {
        dt_iop_module_t *cb = l->data;
        if(g_list_find(_s.deleted, cb) || g_strcmp0(cb->op, "colorbalancergb")) continue;
        const int slot = _hsl_global_slot(cb);
        if(slot <= 0) continue;
        dt_iop_module_t *ch = _hsl_find_instance("colorharmonizer", NULL, slot, FALSE);
        double ha = 0.0, sg = 0.0, bg = 0.0, ct = 0.0, pull = 0.0;
        if(!session_read_field(cb, "hue_angle", FALSE, &ha, err)
           || !session_read_field(cb, "saturation_global", FALSE, &sg, err)
           || !session_read_field(cb, "brilliance_global", FALSE, &bg, err)
           || !session_read_field(cb, "contrast", FALSE, &ct, err))
          return FALSE;
        if(ch && !session_read_field(ch, "pull_strength", FALSE, &pull, err)) return FALSE;
        const gboolean has_adj = fabs(ha) > 1e-6 || fabs(sg) > 1e-6 || fabs(bg) > 1e-6
                                 || fabs(ct) > 1e-6 || pull > 1e-6;
        const gboolean want_cb = !bw_mode && has_adj;
        if(cb->enabled != want_cb)
        {
          cb->enabled = want_cb;
          dt_dev_add_history_item_ext(&_s.dev, cb, cb->enabled, TRUE);
          earliest = MIN(earliest, cb->iop_order);
        }
        if(ch)
        {
          const gboolean want_ch = !bw_mode && pull > 1e-6;
          if(ch->enabled != want_ch)
          {
            ch->enabled = want_ch;
            dt_dev_add_history_item_ext(&_s.dev, ch, ch->enabled, TRUE);
            earliest = MIN(earliest, ch->iop_order);
          }
        }
      }
      if(earliest < INT_MAX)
      {
        masks_invalidate_from(earliest, "hsl ");
        session_changed(DT_DEV_PIPE_SYNCH);
      }
    }
    json_builder_set_member_name(b, "colors");
    return masks_hsl_custom_json(mask, b, err);
  }

  JsonNode *cn = json_object_get_member(req, "colors");
  if(!cn || !JSON_NODE_HOLDS_ARRAY(cn))
  {
    *err = g_strdup("'colors' must be an array");
    return FALSE;
  }
  JsonArray *colors = json_node_get_array(cn);
  const guint n = json_array_get_length(colors);

  gboolean mask_invert = FALSE;
  float mask_opacity = 100.0f, mask_feather = 0.0f, mask_blur = 0.0f, mask_detail = 0.0f, mask_contrast = 0.0f;
  if(root)
    _hsl_parent_blend_props(root, mask, &mask_invert, &mask_opacity, &mask_feather,
                            &mask_blur, &mask_detail, &mask_contrast);
  // the request's are newer than the instances': with a custom color as the
  // mask's only adjustment, the instance read back would be the color's own
  mask_invert = json_object_get_boolean_member_with_default(req, "invert", mask_invert);
  mask_opacity = CLAMP(json_object_get_double_member_with_default(req, "opacity", mask_opacity), 0.0, 100.0);
  JsonObject *refine = json_object_has_member(req, "refine")
    ? json_object_get_object_member(req, "refine") : NULL;

  dt_iop_module_t *prev = mask ? dt_iop_get_module_by_op_priority(_s.dev.iop, _MASK_ANCHOR, 0)
                               : dt_iop_get_module_by_op_priority(_s.dev.iop, "colorequal", 0);
  int earliest = INT_MAX;

  for(guint idx = 0; idx < n; idx++)
  {
    JsonObject *o = json_array_get_object_element(colors, idx);
    if(!o) continue;
    const int slot = (int)idx + 1;
    const double hue = CLAMP(json_object_get_double_member_with_default(o, "hue", 0.0), -100.0, 100.0);
    const double sat = CLAMP(json_object_get_double_member_with_default(o, "saturation", 0.0), -100.0, 100.0);
    const double light = CLAMP(json_object_get_double_member_with_default(o, "lightness", 0.0), -100.0, 100.0);
    const double unif = CLAMP(json_object_get_double_member_with_default(o, "uniformity", 0.0), 0.0, 100.0);
    const double fulcrum = CLAMP(json_object_get_double_member_with_default(o, "fulcrum", 0.1845), 0.001, 1.0);
    const gboolean hidden = json_object_get_boolean_member_with_default(o, "hidden", FALSE);
    JsonNode *range_node = json_object_has_member(o, "range") ? json_object_get_member(o, "range") : NULL;
    double ucs_hue = -1.0;
    if(json_object_has_member(o, "ucsHue") && !json_object_get_null_member(o, "ucsHue"))
      ucs_hue = json_object_get_double_member(o, "ucsHue");
    if(ucs_hue < 0.0 && range_node && JSON_NODE_HOLDS_OBJECT(range_node)
       && json_object_has_member(json_node_get_object(range_node), "hue"))
      ucs_hue = json_object_get_double_member(json_node_get_object(range_node), "hue");
    if(ucs_hue < 0.0) ucs_hue = 0.0;
    ucs_hue = fmod(ucs_hue, 1.0);
    if(ucs_hue < 0.0) ucs_hue += 1.0;

    // build/update flexi groups for this slot
    char gname[128], cname[128];
    if(root)
    {
      g_snprintf(gname, sizeof(gname), "%s%s#%d", _HSL_MASK_PREFIX, root->name, slot);
      g_snprintf(cname, sizeof(cname), "%s%s%s#%d", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, mask, slot);
    }
    else
    {
      g_snprintf(gname, sizeof(gname), "%s%d", _HSL_RANGE_PREFIX, slot);
      g_snprintf(cname, sizeof(cname), "%s%s%d", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, slot);
    }
    GHashTable *old = g_hash_table_new(NULL, NULL);
    _reach(_group_named(gname), old, 0);
    _reach(_group_named(cname), old, 0);

    dt_masks_form_t *chg = _hsl_set_channels(cname, range_node);
    dt_masks_form_t *grp = _group_named(gname);
    if(root)
    {
      if(!grp)
      {
        grp = _new_form(DT_MASKS_GROUP);
        g_strlcpy(grp->name, gname, sizeof(grp->name));
        _s.dev.forms = g_list_append(_s.dev.forms, grp);
      }
      g_list_free_full(grp->points, free);
      grp->points = NULL;
      grp->points = g_list_append(NULL, dt_masks_marker_new(_s.dev.forms, grp, DT_MASKS_STATE_FLEXI_PRODUCT));
      dt_masks_form_t *mranges = _ranges_group(root);
      int pstate = DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_UNION;
      if(mranges)
      {
        if(mask_invert && !_channels_group(root)) pstate |= DT_MASKS_STATE_INVERSE;
        _member(grp, mranges->formid, pstate, 1.0f);
      }
      else
      {
        if(mask_invert) pstate |= DT_MASKS_STATE_INVERSE;
        _member(grp, root->formid, pstate, 1.0f);
      }
      if(chg && _has_members(chg))
        _member(grp, chg->formid, DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_UNION, 1.0f);
    }
    else if(chg && _has_members(chg))
    {
      if(!grp)
      {
        grp = _new_form(DT_MASKS_GROUP);
        g_strlcpy(grp->name, gname, sizeof(grp->name));
        _s.dev.forms = g_list_append(_s.dev.forms, grp);
      }
      g_list_free_full(grp->points, free);
      grp->points = NULL;
      grp->points = g_list_append(NULL, dt_masks_marker_new(_s.dev.forms, grp, DT_MASKS_STATE_FLEXI_PRODUCT));
      _member(grp, chg->formid, DT_MASKS_STATE_SHOW | DT_MASKS_STATE_USE | DT_MASKS_STATE_UNION, 1.0f);
    }
    else if(grp)
    {
      g_list_free_full(grp->points, free);
      grp->points = NULL;
      grp->name[0] = '\0';
      grp = NULL;
    }

    // both instances are made before either is written: making one rebuilds the
    // pipe, and dt_dev_pixelpipe_synch_all resets the blend parameters, with
    // the mask, of an instance the history does not hold yet
    dt_iop_module_t *cb = _hsl_get_or_make("colorbalancergb", mask, slot, err);
    dt_iop_module_t *ch = cb && unif > 1e-6 ? _hsl_get_or_make("colorharmonizer", mask, slot, err) : NULL;
    if(!cb || (unif > 1e-6 && !ch))
    {
      _free_unreached(old);
      return FALSE;
    }
    const double contrast = CLAMP(-0.35 * (unif / 100.0), -1.0, 1.0);
    if(!session_write_field(cb, "hue_angle", hue * 0.3, err)
       || !session_write_field(cb, "saturation_global", sat * 0.01, err)
       || !session_write_field(cb, "brilliance_global", light * 0.01, err)
       || !session_write_field(cb, "grey_fulcrum", fulcrum, err)
       || !session_write_field(cb, "contrast", contrast, err))
    {
      _free_unreached(old);
      return FALSE;
    }
    dt_develop_blend_params_t *bp = cb->blend_params;
    bp->blend_cst = DEVELOP_BLEND_CS_RGB_SCENE;
    bp->blendif = 0;
    memset(bp->blendif_parameters, 0, sizeof(bp->blendif_parameters));
    memset(bp->blendif_boost_factors, 0, sizeof(bp->blendif_boost_factors));
    bp->mask_combine &= ~(DEVELOP_COMBINE_INV | DEVELOP_COMBINE_MASKS_POS | DEVELOP_COMBINE_INCL);
    if(grp)
    {
      bp->mask_mode = DEVELOP_MASK_ENABLED | DEVELOP_MASK_FLEXI;
      bp->mask_id = grp->formid;
    }
    else
    {
      bp->mask_mode = DEVELOP_MASK_DISABLED;
      bp->mask_id = NO_MASKID;
    }
    bp->opacity = root ? mask_opacity : 100.0f;
    bp->feathering_radius = root ? mask_feather : 0.0f;
    bp->blur_radius = root ? mask_blur : 0.0f;
    bp->details = root ? mask_detail : 0.0f;
    bp->contrast = root ? mask_contrast : 0.0f;
    if(root) session_refine_into(bp, refine);

    const gboolean muted = hidden || (!mask && bw_mode);
    const gboolean has_adj = fabs(hue) > 1e-6 || fabs(sat) > 1e-6 || fabs(light) > 1e-6 || unif > 1e-6;
    cb->enabled = !muted && has_adj;

    if(ch)
    {
      if(!session_write_field(ch, "rule", 0.0, err)
         || !session_write_field(ch, "anchor_hue", ucs_hue, err)
         || !session_write_field(ch, "pull_strength", CLAMP(unif / 100.0, 0.0, 1.0), err)
         || !session_write_field(ch, "smoothing", 0.0, err))
      {
        _free_unreached(old);
        return FALSE;
      }
      memcpy(ch->blend_params, bp, sizeof(dt_develop_blend_params_t));
      ch->enabled = !muted;
    }
    else
    {
      dt_iop_module_t *old_ch = _hsl_find_instance("colorharmonizer", mask, slot, FALSE);
      if(old_ch)
      {
        earliest = MIN(earliest, old_ch->iop_order);
        _hsl_retire_instance(old_ch);
        dt_dev_add_masks_history_item_ext(&_s.dev, old_ch, FALSE, TRUE);
      }
    }

    // pipe placement: global immediately after colorequal#0 (before _MASK_ANCHOR),
    // masked after _MASK_ANCHOR, with colorharmonizer immediately ahead of colorbalancergb
    if(!mask)
    {
      if(ch && prev)
      {
        GList *pl = g_list_find(_s.dev.iop, prev);
        if((!pl || !pl->next || pl->next->data != ch) && dt_ioppr_check_can_move_after_iop(_s.dev.iop, ch, prev))
          dt_ioppr_move_iop_after(&_s.dev, ch, prev);
      }
      if(ch) prev = ch;
      if(prev)
      {
        GList *pl = g_list_find(_s.dev.iop, prev);
        if((!pl || !pl->next || pl->next->data != cb) && dt_ioppr_check_can_move_after_iop(_s.dev.iop, cb, prev))
          dt_ioppr_move_iop_after(&_s.dev, cb, prev);
      }
      prev = cb;
    }
    else if(ch && ch->iop_order > cb->iop_order && dt_ioppr_check_can_move_before_iop(_s.dev.iop, ch, cb))
      dt_ioppr_move_iop_before(&_s.dev, ch, cb);

    _free_unreached(old);
    if(ch)
    {
      dt_dev_add_masks_history_item_ext(&_s.dev, ch, ch->enabled, TRUE);
      earliest = MIN(earliest, ch->iop_order);
    }
    dt_dev_add_masks_history_item_ext(&_s.dev, cb, cb->enabled, TRUE);
    earliest = MIN(earliest, cb->iop_order);
  }

  // retire any unused slots (slot > n) for this scope
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(g_list_find(_s.deleted, m) || !_hsl_is_op(m->op)) continue;
    const int slot = mask ? _hsl_tag_slot(_mask_instance_tag(m, mask)) : _hsl_global_slot(m);
    if(slot <= (int)n) continue;
    char gname[128], cname[128];
    if(root)
    {
      g_snprintf(gname, sizeof(gname), "%s%s#%d", _HSL_MASK_PREFIX, root->name, slot);
      g_snprintf(cname, sizeof(cname), "%s%s%s#%d", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, mask, slot);
    }
    else
    {
      g_snprintf(gname, sizeof(gname), "%s%d", _HSL_RANGE_PREFIX, slot);
      g_snprintf(cname, sizeof(cname), "%s%s%d", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, slot);
    }
    GHashTable *old = g_hash_table_new(NULL, NULL);
    dt_masks_form_t *grp = _group_named(gname);
    dt_masks_form_t *chg = _group_named(cname);
    _reach(grp, old, 0);
    _reach(chg, old, 0);
    if(m->blend_params && dt_is_valid_maskid(m->blend_params->mask_id))
      _reach(dt_masks_get_from_id(&_s.dev, m->blend_params->mask_id), old, 0);
    if(grp) grp->name[0] = '\0';
    if(chg) chg->name[0] = '\0';
    earliest = MIN(earliest, m->iop_order);
    _hsl_retire_instance(m);
    _free_unreached(old);
    dt_dev_add_masks_history_item_ext(&_s.dev, m, FALSE, TRUE);
  }

  if(earliest < INT_MAX)
  {
    masks_invalidate_from(earliest, "hsl ");
    session_changed(DT_DEV_PIPE_SYNCH);
  }
  json_builder_set_member_name(b, "colors");
  return masks_hsl_custom_json(mask, b, err);
}

// where a new spot should copy from, as Lightroom picks it: the nearby
// place whose surroundings look most like the spot's own, which are
// untouched. measured on a small render, gray, over a ring just outside
// the spot, the spot itself kept clear of its source
gboolean masks_spot_source(JsonObject *o, JsonBuilder *b, char **err)
{
  const char *spot_mode = json_object_get_string_member_with_default(o, "mode", "heal");
  if(!g_strcmp0(spot_mode, "fill") || !g_strcmp0(spot_mode, "blur"))
  {
    *err = g_strdup("a fill or blur spot has no source");
    return FALSE;
  }
  int W = 0, H = 0;
  uint8_t *rgb = ai_shown_rgb(768, FALSE, &W, &H, err);
  if(!rgb) return FALSE;
  const size_t n = (size_t)W * H;
  float *gray = g_malloc(n * sizeof(float));
  for(size_t k = 0; k < n; k++)
    gray[k] = 0.299f * rgb[3 * k] + 0.587f * rgb[3 * k + 1] + 0.114f * rgb[3 * k + 2];
  g_free(rgb);

  // the spot as a polyline (one point for a circle) and a radius, in pixels
  const char *type = json_object_get_string_member_with_default(o, "type", "circle");
  const gboolean brush = !g_strcmp0(type, "brush");
  JsonArray *pts = brush && json_object_has_member(o, "points") ? json_object_get_array_member(o, "points") : NULL;
  const guint np = pts ? MAX(1, json_array_get_length(pts)) : 1;
  float *line = g_malloc(2 * np * sizeof(float));
  for(guint k = 0; k < np; k++)
  {
    JsonArray *p = pts ? json_array_get_array_element(pts, k) : NULL;
    line[2 * k] = (p ? json_array_get_double_element(p, 0) : json_object_get_double_member_with_default(o, "x", 0.5)) * W;
    line[2 * k + 1] = (p ? json_array_get_double_element(p, 1) : json_object_get_double_member_with_default(o, "y", 0.5)) * H;
  }
  const float r = MAX(2.0f, (brush ? json_object_get_double_member_with_default(o, "size", 0.05) / 2.0f
                                   : json_object_get_double_member_with_default(o, "r", 0.02)) * W);
  float x0 = W, y0 = H, x1 = 0, y1 = 0;
  for(guint k = 0; k < np; k++)
  {
    x0 = fminf(x0, line[2 * k]); x1 = fmaxf(x1, line[2 * k]);
    y0 = fminf(y0, line[2 * k + 1]); y1 = fmaxf(y1, line[2 * k + 1]);
  }
  // the ring's pixels: between r and 1.6 r from the spot, at most a few
  // thousand of them, evenly picked
  const float ring = 1.6f * r;
  GArray *ringpx = g_array_new(FALSE, FALSE, sizeof(int) * 2);
  for(int y = MAX(0, (int)(y0 - ring)); y <= MIN(H - 1, (int)(y1 + ring)); y++)
    for(int x = MAX(0, (int)(x0 - ring)); x <= MIN(W - 1, (int)(x1 + ring)); x++)
    {
      float best = INFINITY;
      for(guint k = 0; k < np; k++)
      {
        const float ax = line[2 * k], ay = line[2 * k + 1];
        const float bx = line[2 * MIN(k + 1, np - 1)], by = line[2 * MIN(k + 1, np - 1) + 1];
        const float lx = bx - ax, ly = by - ay, l2 = lx * lx + ly * ly;
        const float t = l2 > 0.0f ? CLAMP(((x - ax) * lx + (y - ay) * ly) / l2, 0.0f, 1.0f) : 0.0f;
        best = fminf(best, hypotf(x - (ax + t * lx), y - (ay + t * ly)));
      }
      if(best > r && best <= ring)
      {
        const int xy[2] = { x, y };
        g_array_append_val(ringpx, xy);
      }
    }
  const float fx = line[0], fy = line[1];
  g_free(line);
  const guint nr = ringpx->len, step = MAX(1, nr / 3000);

  // candidates on a grid around the spot, far enough that the source
  // keeps clear of it, near enough to share its light
  const float extent = fmaxf(x1 - x0, y1 - y0) + 2.0f * r;
  const float reach = fmaxf(3.0f * extent, 0.12f * MAX(W, H));
  const float grid = fmaxf(1.0f, r / 2.0f);
  float best = INFINITY, bdx = extent, bdy = 0.0f;
  for(float dy = -reach; dy <= reach; dy += grid)
    for(float dx = -reach; dx <= reach; dx += grid)
    {
      if(fabsf(dx) < extent && fabsf(dy) < extent) continue;
      const float d = hypotf(dx, dy);
      if(d > reach || x0 - r + dx < 0 || y0 - r + dy < 0 || x1 + r + dx >= W || y1 + r + dy >= H) continue;
      double ssd = 0.0;
      int cnt = 0;
      for(guint k = 0; k < nr; k += step)
      {
        const int *xy = &g_array_index(ringpx, int, 2 * k);
        const int sx = xy[0] + (int)dx, sy = xy[1] + (int)dy;
        if(sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
        const float e = gray[(size_t)xy[1] * W + xy[0]] - gray[(size_t)sy * W + sx];
        ssd += e * e;
        cnt++;
      }
      if(!cnt) continue;
      // a little for distance, so of two alike the nearer wins
      const float score = ssd / cnt * (1.0f + 0.5f * d / reach);
      if(score < best)
      {
        best = score;
        bdx = dx;
        bdy = dy;
      }
    }
  g_array_free(ringpx, TRUE);
  g_free(gray);
  masks_add_num(b, "sx", (fx + bdx) / W);
  masks_add_num(b, "sy", (fy + bdy) / H);
  return TRUE;
}

// a mask's instances are named after it, or after it and "#tag" for a
// second instance of one module (diffuse serves Texture and Sharpening).
// the tag, "" for none, when `m` is one of them, else NULL
static const char *_mask_instance_tag(const dt_iop_module_t *m, const char *name)
{
  const size_t n = strlen(name);
  if(!m->multi_name_hand_edited || strncmp(m->multi_name, name, n)) return NULL;
  if(!m->multi_name[n]) return "";
  return m->multi_name[n] == '#' ? m->multi_name + n + 1 : NULL;
}

// a path of an object component as _object_paths() takes it
static void _object_path_json(JsonBuilder *b, const dt_masks_form_t *f, const gboolean hole)
{
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "hole");
  json_builder_add_boolean_value(b, hole);
  _path_points_json(b, f);
  json_builder_end_object(b);
}

// a run of an object component's paths read back, into `*run`
static void _object_run_close(JsonBuilder *b, const char *member, JsonBuilder **run)
{
  if(!*run) return;
  json_builder_end_array(*run);
  json_builder_set_member_name(b, member);
  json_builder_add_value(b, json_builder_get_root(*run));
  g_object_unref(*run);
  *run = NULL;
}

// an object component's `backdrop` read back from its backdrop shape `bd`,
// with its edge and plain paths from `*edge` and `*plain`; a pixel object
// has none, its edge being its stored pixels (_object_pixels)
static void _backdrop_json(JsonBuilder *b, const dt_masks_form_t *bd, JsonBuilder **edge, JsonBuilder **plain)
{
  const dt_masks_point_parametric_t *pp = bd->points->data;
  const int ch = DEVELOP_BLENDIF_hz_in;
  json_builder_set_member_name(b, "backdrop");
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "range");
  json_builder_begin_array(b);
  for(int i = 0; i < 4; i++)
    json_builder_add_double_value(b, (double)pp->blendif_parameters[4 * ch + i] * exp2(pp->blendif_boost_factors[ch]));
  json_builder_end_array(b);
  if(*edge)
    _object_run_close(b, "paths", edge);
  else
  {
    json_builder_set_member_name(b, "paths");
    json_builder_begin_array(b);
    json_builder_end_array(b);
  }
  _object_run_close(b, "plain", plain);
  json_builder_set_member_name(b, "off");
  json_builder_add_boolean_value(b, g_str_has_suffix(bd->name, "~off"));
  json_builder_end_object(b);
}

// the end of an object component read back: its paths, then its backdrop
// from the edge paths in `*edge`, the plain ones in `*plain` and the
// backdrop shape `bd`, if it had them
static void _object_close(JsonBuilder *b, JsonBuilder **edge, JsonBuilder **plain, const dt_masks_form_t *bd)
{
  json_builder_end_array(b);
  if(*edge && bd && bd->points) _backdrop_json(b, bd, edge, plain);
  json_builder_end_object(b);
  if(*edge) g_object_unref(*edge);
  if(*plain) g_object_unref(*plain);
  *edge = *plain = NULL;
}

// a mask's shape read back: its form, whether it takes away, and whether
// it is kept switched off (_object_shapes)
typedef struct _flat_t
{
  const dt_masks_form_t *f;
  gboolean subtract, off;
  float blur;  // the member's element refinement's blur radius (a pixel object's feather), else 0
} _flat_t;

// the shapes of mask tree `grp` in the order a classic group lists them,
// each adding or taking away (`sub` for the first), the reverse of
// dt_masks_group_mark_classic_runs, which nests what comes before an
// operator's run as its first member. its parametric channels, which
// multiply into the shapes, go to `chans`. an older edit's tree, as
// darktable converted it, reads the same way
static void _flatten(const dt_masks_form_t *grp, const gboolean sub, GArray *shapes, GPtrArray *chans,
                     const int depth)
{
  if(depth > DT_MASKS_NESTING_MAX) return;
  const dt_masks_point_group_t *mk = dt_masks_group_marker(grp);
  const gboolean difference = mk && (mk->state & DT_MASKS_STATE_FLEXI_DIFFERENCE);
  gboolean first = TRUE;
  for(const GList *l = grp->points; l; l = g_list_next(l))
  {
    const dt_masks_point_group_t *pt = l->data;
    if(dt_masks_point_is_marker(pt)) continue;
    const dt_masks_form_t *f = dt_masks_get_from_id(&_s.dev, pt->formid);
    if(!f) continue;
    const gboolean off = (pt->state & (DT_MASKS_STATE_DISABLE | DT_MASKS_STATE_HIDDEN)) != 0;
    if((f->type & DT_MASKS_PARAMETRIC) && !_is_backdrop_shape(f))
    {
      if(!off) g_ptr_array_add(chans, (gpointer)f);
      continue;
    }
    // a classic group, which a conversion leaves nested in another, keeps
    // the operator on each member
    const gboolean s = first ? sub
                     : mk ? difference : (pt->state & DT_MASKS_STATE_DIFFERENCE) != 0;
    if(f->type & DT_MASKS_GROUP)
      _flatten(f, s, shapes, chans, depth + 1);
    else
    {
      const _flat_t e = { f, s, off,
                          pt->refinement.enabled == DT_MASKS_REFINE_ELEMENT ? pt->refinement.blur_radius : 0.0f };
      g_array_append_val(shapes, e);
    }
    if(!off) first = FALSE;
  }
}

static void _read_recipe(JsonBuilder *b, const dt_masks_form_t *grp, const guint component)
{
  GHashTable *forms = _mask_forms(grp);
  GString *encoded = g_string_new(NULL);
  for(guint chunk = 0; chunk < 4096; chunk++)
  {
    gchar prefix[64];
    g_snprintf(prefix, sizeof(prefix), _AI_RECIPE "%u:%u:", component, chunk);
    GHashTableIter it; gpointer key; const char *part = NULL;
    g_hash_table_iter_init(&it, forms);
    while(g_hash_table_iter_next(&it, &key, NULL))
    {
      const dt_masks_form_t *f = key;
      if(g_str_has_prefix(f->name, prefix)) { part = f->name + strlen(prefix); break; }
    }
    if(!part) break;
    g_string_append(encoded, part);
  }
  if(encoded->len)
  {
    gsize size; guchar *json = g_base64_decode(encoded->str, &size);
    gchar *terminated = g_strndup((const gchar *)json, size);
    JsonNode *node = json_from_string(terminated, NULL);
    if(node && JSON_NODE_HOLDS_OBJECT(node))
    {
      _recipe_coordinates(json_node_get_object(node), _to_shown);
      json_builder_set_member_name(b, "ai"); json_builder_add_value(b, node);
    }
    else if(node) json_node_free(node);
    g_free(terminated); g_free(json);
  }
  g_string_free(encoded, TRUE); g_hash_table_destroy(forms);
}

// the tree mask `grp` is read from: its ranges group, or in an older edit
// an instance's tree of its own, one blending in scene-referred RGB first
// (the others have no ranges), else its group
static const dt_masks_form_t *_mask_tree(const dt_masks_form_t *grp)
{
  const dt_masks_form_t *ranged = _ranges_group(grp);
  if(ranged) return ranged;
  const dt_masks_form_t *best = grp;
  int rank = 0;
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    if(masks_instance_group(m) != grp) continue;
    const dt_masks_form_t *f = dt_masks_get_from_id(&_s.dev, m->blend_params->mask_id);
    if(!f || !(f->type & DT_MASKS_GROUP) || f == grp) continue;
    const int r = 1 + 2 * (m->blend_params->blend_cst == DEVELOP_BLEND_CS_RGB_SCENE) + m->enabled;
    if(r > rank)
    {
      rank = r;
      best = f;
    }
  }
  return best;
}

// parametric channels `chans` as the range components they make
static void _channels_json(JsonBuilder *b, const GPtrArray *chans)
{
  dt_develop_blend_params_t bp = { 0 };
  bp.blend_cst = DEVELOP_BLEND_CS_RGB_SCENE;
  for(guint i = 0; i < chans->len; i++)
  {
    const dt_masks_form_t *f = g_ptr_array_index(chans, i);
    const dt_masks_point_parametric_t *p = f->points ? f->points->data : NULL;
    if(!p || p->colorspace != DEVELOP_BLEND_CS_RGB_SCENE) continue;
    const dt_iop_gui_blendif_channel_t *table = dt_develop_blendif_channels_for_csp(DEVELOP_BLEND_CS_RGB_SCENE);
    for(int slot = 0; slot < DEVELOP_BLENDIF_SIZE; slot++)
    {
      if(!(p->blendif & (1u << slot))) continue;
      if(table && (((p->disabled & 1) && table[p->channel].param_channels[0] == slot)
                   || ((p->disabled & 2) && table[p->channel].param_channels[1] == slot)))
        continue;
      bp.blendif |= (1u << slot) | (p->blendif & (1u << (slot + 16)));
      memcpy(bp.blendif_parameters + 4 * slot, p->blendif_parameters + 4 * slot, 4 * sizeof(float));
      bp.blendif_boost_factors[slot] = p->blendif_boost_factors[slot];
    }
  }
  if(bp.blendif) _ranges_json(b, &bp);
}

// every client mask: its shapes, whether it is inverted, and for each
// instance it drives, whether it is on and the asked-for fields
// ({ op: [field, ...] } in `fields`; a tagged instance is "op#tag")
static void _mask_introspected_bytes(const dt_introspection_field_t *f, gboolean *bytes, const size_t size,
                                     const size_t adjustment)
{
  if(!f) return;
  if(f->header.type == DT_INTROSPECTION_TYPE_STRUCT)
  {
    for(size_t i = 0; i < f->Struct.entries; i++)
      _mask_introspected_bytes(f->Struct.fields[i], bytes, size, adjustment);
    return;
  }
  if(f->header.type == DT_INTROSPECTION_TYPE_UNION)
  {
    for(size_t i = 0; i < f->Union.entries; i++)
      _mask_introspected_bytes(f->Union.fields[i], bytes, size, adjustment);
    return;
  }
  if(f->header.type == DT_INTROSPECTION_TYPE_ARRAY)
  {
    const dt_introspection_field_t *element = f->Array.field;
    for(size_t i = 0; element && i < f->Array.count; i++)
      _mask_introspected_bytes(element, bytes, size, adjustment + i * element->header.size);
    return;
  }
  const size_t start = f->header.offset + adjustment;
  if(start >= size) return;
  const size_t end = MIN(size, start + f->header.size);
  for(size_t i = start; i < end; i++) bytes[i] = TRUE;
}

static gboolean _mask_instance_extra(dt_iop_module_t *mod, JsonArray *want)
{
  // No local field list means there is no Simple representation for this op.
  if(!want) return TRUE;
  // an instance read from the history has the module's plain defaults, not
  // those for this image and instance that masks_named_instance() gave it, so
  // settings nobody made would read as edits (exposure's compensation, denoise's
  // noise profile). only default_params is written
  if(mod->reload_defaults) mod->reload_defaults(mod);
  if(!mod->params_size || !memcmp(mod->params, mod->default_params, mod->params_size)) return FALSE;
  const dt_introspection_t *intro = mod->so->have_introspection ? mod->get_introspection() : NULL;
  if(!intro || !intro->field) return TRUE;
  gboolean *covered = g_new0(gboolean, mod->params_size);
  gboolean *introspected = g_new0(gboolean, mod->params_size);
  _mask_introspected_bytes(intro->field, introspected, mod->params_size, 0);
  for(guint i = 0; i < json_array_get_length(want); i++)
  {
    const char *path = json_array_get_string_element(want, i);
    dt_introspection_field_t *f = NULL;
    char *err = NULL;
    void *p = session_field_in(mod, mod->default_params, path, &f, &err);
    g_free(err);
    if(!p || !f) continue;
    const ptrdiff_t at = (uint8_t *)p - (uint8_t *)mod->default_params;
    if(at < 0 || (size_t)at >= mod->params_size) continue;
    const size_t end = MIN(mod->params_size, (size_t)at + f->header.size);
    for(size_t j = (size_t)at; j < end; j++) covered[j] = TRUE;
  }
  // with a custom illuminant the temperature follows x and y
  // (wb_illuminant_custom_changed()) and nothing renders from it
  if(!g_strcmp0(mod->op, "channelmixerrgb"))
  {
    dt_introspection_field_t *f = NULL;
    char *err = NULL;
    const int *illuminant = session_field_in(mod, mod->params, "illuminant", &f, &err);
    g_free(err);
    err = NULL;
    const uint8_t *temperature = session_field_in(mod, mod->params, "temperature", &f, &err);
    g_free(err);
    if(illuminant && temperature && *illuminant == DT_ILLUMINANT_CUSTOM)
      for(size_t j = 0; j < sizeof(float); j++) covered[temperature - (const uint8_t *)mod->params + j] = TRUE;
  }
  gboolean extra = FALSE;
  const uint8_t *params = mod->params, *defaults = mod->default_params;
  for(size_t i = 0; i < mod->params_size; i++)
    if(introspected[i] && !covered[i] && params[i] != defaults[i]) { extra = TRUE; break; }
  g_free(covered);
  g_free(introspected);
  return extra;
}

// whether component `comp` of mask `grp` has an Immage AI recipe: what tells
// an object this app stored as pixels from one darktable made
static gboolean _has_recipe(const dt_masks_form_t *grp, const guint comp)
{
  gchar prefix[64];
  g_snprintf(prefix, sizeof(prefix), _AI_RECIPE "%u:0:", comp);
  GHashTable *forms = _mask_forms(grp);
  GHashTableIter it;
  gpointer key;
  gboolean found = FALSE;
  g_hash_table_iter_init(&it, forms);
  while(!found && g_hash_table_iter_next(&it, &key, NULL))
    found = g_str_has_prefix(((const dt_masks_form_t *)key)->name, prefix);
  g_hash_table_destroy(forms);
  return found;
}

#ifdef HAVE_AI
// the outlines of stored masks, "imgid:entry" -> the traced paths as ai.c
// gives them, in input-image units. an entry is named by its content, so one
// kept never goes stale. only this loop (the engine's request thread) uses it
static GHashTable *_outlines = NULL;

// `n` points of the input image (0-1) as points of the shown image, in one
// call: the same map as _to_shown(), whose transform costs the same for a
// point as for all of them
static void _to_shown_many(float *p, const size_t n)
{
  for(size_t i = 0; i < n; i++)
  {
    p[2 * i] *= _s.pipe.iwidth;
    p[2 * i + 1] *= _s.pipe.iheight;
  }
  session_distort(&_s.pipe, FALSE, 0, DT_DEV_TRANSFORM_DIR_ALL, p, n);
  for(size_t i = 0; i < n; i++)
  {
    p[2 * i] /= _s.pipe.processed_width;
    p[2 * i + 1] /= _s.pipe.processed_height;
  }
}

// the outline of the pixel entry `ref` points at, as the object's `paths`
// (for the overlay and the panel only; the pipe reads the entry itself).
// reading it is file work on this loop, the engine's request thread, which
// the first time costs a zip read: so never from a drive that is held, and
// on a share that answers slowly this is the stall the rest of the request
// loop waits on; the outline is kept after, so each entry is read once.
// nothing is written when the entry cannot be read for now (the drive, or
// memory); `missing` when it is not there or damaged, which the page may
// regenerate from the recipe. the form is kept either way
static void _pixel_paths_json(JsonBuilder *b, const dt_dtdata_ref_t *ref)
{
  gchar *key = g_strdup_printf("%d:%s", (int)_s.imgid, ref->entry);
  JsonNode *node = _outlines ? g_hash_table_lookup(_outlines, key) : NULL;
  if(!node)
  {
    char path[PATH_MAX] = { 0 };
    gboolean from_cache = FALSE;
    dt_image_full_path(_s.imgid, path, sizeof(path), &from_cache);
    if(path[0] && drives_path_held(path))
    {
      g_free(key);
      return;
    }
    int w = 0, h = 0;
    float *m = dt_dtdata_read_gray(_s.imgid, ref, &w, &h);
    if(!m)
    {
      // with a size, the entry is fine and memory was short
      if(!(w > 0 && h > 0))
      {
        json_builder_set_member_name(b, "missing");
        json_builder_add_boolean_value(b, TRUE);
      }
      g_free(key);
      return;
    }
    JsonBuilder *t = json_builder_new();
    json_builder_begin_object(t);
    ai_outline_json(t, "paths", m, w, h, NULL);
    json_builder_end_object(t);
    dt_free_align(m);
    JsonNode *root = json_builder_get_root(t);
    node = json_node_copy(json_object_get_member(json_node_get_object(root), "paths"));
    json_node_free(root);
    g_object_unref(t);
    if(!_outlines) _outlines = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, (GDestroyNotify)json_node_free);
    if(g_hash_table_size(_outlines) >= 32) g_hash_table_remove_all(_outlines);
    g_hash_table_insert(_outlines, g_strdup(key), node);
  }
  g_free(key);
  JsonArray *paths = json_node_get_array(node);
  size_t n = 0;
  for(guint i = 0; i < json_array_get_length(paths); i++)
    n += json_array_get_length(json_object_get_array_member(json_array_get_object_element(paths, i), "points"));
  float *v = g_malloc(sizeof(float) * 6 * MAX(n, 1)), *at = v;
  for(guint i = 0; i < json_array_get_length(paths); i++)
  {
    JsonArray *pts = json_object_get_array_member(json_array_get_object_element(paths, i), "points");
    for(guint j = 0; j < json_array_get_length(pts); j++)
      for(int c = 0; c < 6; c++) *at++ = json_array_get_double_element(json_array_get_array_element(pts, j), c);
  }
  _to_shown_many(v, 3 * n);
  at = v;
  json_builder_set_member_name(b, "paths");
  json_builder_begin_array(b);
  for(guint i = 0; i < json_array_get_length(paths); i++)
  {
    JsonObject *p = json_array_get_object_element(paths, i);
    JsonArray *pts = json_object_get_array_member(p, "points");
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "hole");
    json_builder_add_boolean_value(b, json_object_get_boolean_member(p, "hole"));
    json_builder_set_member_name(b, "points");
    json_builder_begin_array(b);
    for(guint j = 0; j < json_array_get_length(pts); j++)
    {
      json_builder_begin_array(b);
      for(int c = 0; c < 6; c++) json_builder_add_double_value(b, *at++);
      json_builder_end_array(b);
    }
    json_builder_end_array(b);
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  g_free(v);
}
#endif

// an object this app stored as pixels, read back as masks_mask() takes it:
// its recipe, mode, feather (the member's element blur), the sidecar
// reference as `pixels`, and its outline
static void _pixel_object_json(JsonBuilder *b, const dt_masks_form_t *grp, const _flat_t *e, const unsigned comp,
                               const dt_masks_form_t *bd)
{
  const dt_dtdata_ref_t *ref = e->f->points->data;
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "type");
  json_builder_add_string_value(b, "object");
  _read_recipe(b, grp, comp);
  json_builder_set_member_name(b, "mode");
  json_builder_add_string_value(b, e->subtract ? "subtract" : "add");
  masks_add_num(b, "feather", e->blur / (_PIXEL_BLUR * MIN(_s.pipe.iwidth, _s.pipe.iheight)));
  json_builder_set_member_name(b, "pixels");
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "entry");
  json_builder_add_string_value(b, ref->entry);
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, ref->width);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, ref->height);
  json_builder_set_member_name(b, "bpc");
  json_builder_add_int_value(b, ref->bpc);
  json_builder_set_member_name(b, "producer");
  json_builder_add_string_value(b, ref->producer);
  json_builder_end_object(b);
  if(bd && bd->points)
  {
    JsonBuilder *none = NULL, *none2 = NULL;
    _backdrop_json(b, bd, &none, &none2);
  }
#ifdef HAVE_AI
  _pixel_paths_json(b, ref);
#endif
  json_builder_end_object(b);
}

gboolean masks_masks(JsonObject *fields, JsonBuilder *b, char **err)
{
  json_builder_set_member_name(b, "masks");
  json_builder_begin_array(b);
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    const dt_masks_form_t *grp = l->data;
    const char *name = (grp->type & DT_MASKS_GROUP) ? masks_mask_name(grp->name) : NULL;
    // a second group of the name is a conversion's copy (_mask_forms)
    if(!name || _mask_group(name) != grp) continue;
    GArray *flat = g_array_new(FALSE, FALSE, sizeof(_flat_t));
    GPtrArray *chans = g_ptr_array_new();
    _flatten(_mask_tree(grp), FALSE, flat, chans, 0);
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "name");
    json_builder_add_string_value(b, name);
    json_builder_set_member_name(b, "shapes");
    json_builder_begin_array(b);
    // an object component is several paths in a row, named "#k.i"; with
    // a backdrop, its edge paths "#k.i~" and backdrop shape "#k~" first,
    // and its plain paths "#k.i^" last. one stored as pixels is one form
    // "#k", after its grown edge "#k~" and backdrop shape when it has them
    int open_obj = -1;
    JsonBuilder *edge = NULL, *plain = NULL;
    const dt_masks_form_t *bd = NULL;
    for(guint i = 0; i < flat->len; i++)
    {
      const _flat_t *e = &g_array_index(flat, _flat_t, i);
      const dt_masks_form_t *f = e->f;
      if(_is_base_shape(f)) continue;
      const char *hash = strrchr(f->name, '#');
      unsigned comp = 0, part = 0;
      const gboolean is_bd = _is_backdrop_shape(f) && hash && sscanf(hash + 1, "%u", &comp) == 1;
      const gboolean is_obj = is_bd
        || ((f->type & DT_MASKS_PATH) && hash && sscanf(hash + 1, "%u.%u", &comp, &part) == 2);
      if(open_obj >= 0 && (!is_obj || (int)comp != open_obj))
      {
        _object_close(b, &edge, &plain, bd);
        bd = NULL;
        open_obj = -1;
      }
      // a pixel object's grown edge "#k~" goes with its backdrop shape
      // "#k~", read back with the object "#k" after them (_object_pixels)
      if((f->type & DT_MASKS_OBJECT) && hash && strchr(hash, '~')) continue;
      unsigned pcomp = 0;
      if(!is_obj && (f->type & DT_MASKS_OBJECT) && f->points && hash && sscanf(hash + 1, "%u", &pcomp) == 1
         && _has_recipe(grp, pcomp))
      {
        unsigned bcomp = 0;
        const gboolean mine = bd && sscanf(strrchr(bd->name, '#') + 1, "%u", &bcomp) == 1 && bcomp == pcomp;
        _pixel_object_json(b, grp, e, pcomp, mine ? bd : NULL);
        bd = NULL;
        continue;
      }
      if(!is_obj)
      {
        _shape_json(b, f, e->subtract);
        continue;
      }
      if(is_bd)
      {
        bd = f;
        continue;
      }
      const gboolean hole = f->name[strlen(f->name) - 1] == '-';
      const gboolean is_edge = strchr(hash, '~') != NULL, is_plain = strchr(hash, '^') != NULL;
      if(open_obj < 0)
      {
        json_builder_begin_object(b);
        json_builder_set_member_name(b, "type");
        json_builder_add_string_value(b, "object");
        _read_recipe(b, grp, comp);
        // the mode from its first path that is not off: darktable's
        // conversion moves one that is off into the run before it
        gboolean mode_sub = e->subtract != hole;
        for(guint j = i; j < flat->len; j++)
        {
          const _flat_t *q = &g_array_index(flat, _flat_t, j);
          const char *qh = strrchr(q->f->name, '#');
          unsigned qc = 0, qp = 0;
          if(!(q->f->type & DT_MASKS_PATH) || !qh || sscanf(qh + 1, "%u.%u", &qc, &qp) != 2 || qc != comp) continue;
          if(q->off) continue;
          mode_sub = q->subtract != (q->f->name[strlen(q->f->name) - 1] == '-');
          break;
        }
        json_builder_set_member_name(b, "mode");
        json_builder_add_string_value(b, mode_sub ? "subtract" : "add");
        const char *at = strchr(hash, '@');
        if(at)
        {
          // "@near,far,feather", as _object_shapes() wrote it
          gchar **v = g_strsplit(at + 1, ",", 3);
          if(g_strv_length(v) == 3)
          {
            json_builder_set_member_name(b, "depth");
            json_builder_begin_array(b);
            json_builder_add_double_value(b, g_ascii_strtod(v[0], NULL));
            json_builder_add_double_value(b, g_ascii_strtod(v[1], NULL));
            json_builder_end_array(b);
            masks_add_num(b, "feather", g_ascii_strtod(v[2], NULL));
          }
          g_strfreev(v);
        }
        else if(f->points)
        {
          // an AI object's soft edge is its outline's border, as
          // _object_shapes() set it on every point
          masks_add_num(b, "feather", ((const dt_masks_point_path_t *)f->points->data)->border[0]);
        }
        json_builder_set_member_name(b, "paths");
        json_builder_begin_array(b);
        open_obj = comp;
      }
      JsonBuilder **run = is_edge ? &edge : is_plain ? &plain : NULL;
      if(run && !*run)
      {
        *run = json_builder_new();
        json_builder_begin_array(*run);
      }
      _object_path_json(run ? *run : b, f, hole);
    }
    if(open_obj >= 0) _object_close(b, &edge, &plain, bd);
    // the ranges, from its parametric channels
    _channels_json(b, chans);
    g_array_free(flat, TRUE);
    g_ptr_array_free(chans, TRUE);
    json_builder_end_array(b);
    gboolean invert = FALSE;
    double opacity = 100.0;
    const dt_develop_blend_params_t *refined = NULL;
    json_builder_set_member_name(b, "instances");
    json_builder_begin_object(b);
    for(GList *m = _s.dev.iop; m; m = g_list_next(m))
    {
      dt_iop_module_t *mod = m->data;
      if(g_list_find(_s.deleted, mod)) continue;
      const char *tag = _mask_instance_tag(mod, name);
      if(!tag) continue;
      if(_hsl_is_op(mod->op) && _hsl_tag_slot(tag) > 0)
      {
        if(masks_instance_group(mod) == grp && !refined && mod->blend_params)
        {
          invert = _instance_inverted(mod);
          opacity = mod->blend_params->opacity;
          refined = mod->blend_params;
        }
        continue;
      }
      // an instance that is on, else one that is off: a hidden mask has
      // all of them off, and keeps its settings
      if(masks_instance_group(mod) == grp && (mod->enabled || !refined))
      {
        invert = _instance_inverted(mod);
        opacity = mod->blend_params->opacity;
        refined = mod->blend_params;
      }
      gchar *key = tag[0] ? g_strdup_printf("%s#%s", mod->op, tag) : g_strdup(mod->op);
      JsonArray *want = fields && json_object_has_member(fields, key)
        ? json_object_get_array_member(fields, key) : NULL;
      json_builder_set_member_name(b, key);
      g_free(key);
      json_builder_begin_object(b);
      json_builder_set_member_name(b, "enabled");
      json_builder_add_boolean_value(b, mod->enabled);
      json_builder_set_member_name(b, "extra");
      json_builder_add_boolean_value(b, _mask_instance_extra(mod, want));
      json_builder_set_member_name(b, "state");
      session_module_state_json(b, mod, FALSE);
      json_builder_set_member_name(b, "params");
      json_builder_begin_object(b);
      for(guint i = 0; want && i < json_array_get_length(want); i++)
      {
        const char *field = json_array_get_string_element(want, i);
        double num = 0.0;
        if(!session_read_field(mod, field, FALSE, &num, err)) return FALSE;
        masks_add_num(b, field, num);
      }
      json_builder_end_object(b);
      json_builder_end_object(b);
    }
    json_builder_end_object(b);
    json_builder_set_member_name(b, "invert");
    json_builder_add_boolean_value(b, invert);
    masks_add_num(b, "opacity", opacity);
    json_builder_set_member_name(b, "refine");
    json_builder_begin_object(b);
    masks_add_num(b, "feather", refined ? refined->feathering_radius : 0.0);
    masks_add_num(b, "blur", refined ? refined->blur_radius : 0.0);
    masks_add_num(b, "detail", refined ? refined->details : 0.0);
    masks_add_num(b, "contrast", refined ? refined->contrast : 0.0);
    json_builder_end_object(b);
    // the combined masks it is in: its adjustments there are carried by
    // shared instances, and its own instances are off without it being hidden
    json_builder_set_member_name(b, "merged_in");
    json_builder_begin_array(b);
    for(GList *c = _s.dev.forms; c; c = g_list_next(c))
    {
      const dt_masks_form_t *cg = c->data;
      if(!(cg->type & DT_MASKS_GROUP) || !g_str_has_prefix(cg->name, _COMBINED_PREFIX)
         || _combined_group(cg->name + strlen(_COMBINED_PREFIX)) != cg)
        continue;
      for(const GList *p = cg->points; p; p = g_list_next(p))
        if(_holds_mask(p->data, grp))
        {
          json_builder_add_string_value(b, cg->name + strlen(_COMBINED_PREFIX));
          break;
        }
    }
    json_builder_end_array(b);
    json_builder_set_member_name(b, "customHsl");
    if(!masks_hsl_custom_json(name, b, err)) return FALSE;
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  return TRUE;
}

// take a mask away: its instances are switched off and let go of it, and
// its shapes leave the image
gboolean masks_mask_delete(const char *name, char **err)
{
  dt_masks_form_t *grp = _mask_group(name);
  if(!grp)
  {
    *err = g_strdup_printf("no mask '%s'", name);
    return FALSE;
  }
  _combined_adopt(grp);
  _combined_member_changed(grp, TRUE);
  GHashTable *old = _mask_forms(grp);
  _keep_members(old);
  GPtrArray *users = g_ptr_array_new();
  gchar *hsl_mask_prefix = g_strdup_printf("%s%s#", _HSL_MASK_PREFIX, grp->name);
  gchar *hsl_chan_prefix = g_strdup_printf("%s%s%s#", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, name);
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    dt_masks_form_t *f = l->data;
    if((f->type & DT_MASKS_GROUP)
       && (g_str_has_prefix(f->name, hsl_mask_prefix) || g_str_has_prefix(f->name, hsl_chan_prefix)))
    {
      _reach(f, old, 0);
      f->name[0] = '\0';
    }
  }
  g_free(hsl_mask_prefix);
  g_free(hsl_chan_prefix);
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    const gboolean is_hsl = _hsl_is_op(m->op) && _hsl_tag_slot(_mask_instance_tag(m, name)) > 0;
    if(masks_instance_group(m) != grp && !is_hsl) continue;
    if(is_hsl)
    {
      if(m->blend_params && dt_is_valid_maskid(m->blend_params->mask_id))
        _reach(dt_masks_get_from_id(&_s.dev, m->blend_params->mask_id), old, 0);
      _hsl_retire_instance(m);
    }
    else
    {
      m->enabled = FALSE;
      m->blend_params->mask_mode = DEVELOP_MASK_DISABLED;
      m->blend_params->mask_id = 0;
    }
    g_ptr_array_add(users, m);
  }
  // unnamed, nothing keeps the group or its ranges' (_free_unreached)
  dt_masks_form_t *ranged = _ranges_group(grp);
  if(ranged) ranged->name[0] = '\0';
  dt_masks_form_t *channels = _channels_group(grp);
  if(channels) channels->name[0] = '\0';
  grp->name[0] = '\0';
  const dt_mask_id_t id = grp->formid;
  _free_unreached(old);
  for(guint i = 0; i < users->len; i++)
    dt_dev_add_masks_history_item_ext(&_s.dev, g_ptr_array_index(users, i), FALSE, TRUE);
  if(!users->len) _record_unused_mask(id);
  g_ptr_array_free(users, TRUE);
  session_changed(DT_DEV_PIPE_SYNCH);
  return TRUE;
}

// a mask renamed: its group, its shapes (named after it, with their
// component after the last '#'), its ranges' group and the instances
// carrying its adjustments, all ordinary history, so darktable shows the
// new name too
gboolean masks_mask_rename(const char *name, const char *to, char **err)
{
  dt_masks_form_t *grp = _mask_group(name);
  if(!grp)
  {
    *err = g_strdup_printf("no mask '%s'", name);
    return FALSE;
  }
  if(!to || !to[0] || _mask_group(to))
  {
    *err = g_strdup_printf("there is already a mask named '%s'", to ? to : "");
    return FALSE;
  }
  if(strlen(to) > _MASK_NAME_BYTES)
  {
    *err = g_strdup_printf("the mask name '%s' is too long", to);
    return FALSE;
  }
  dt_masks_form_t *ranged = _ranges_group(grp);
  dt_masks_form_t *channels = _channels_group(grp);
  GHashTable *forms = _mask_forms(grp);
  gchar *full = g_strdup(grp->name);
  const size_t n = strlen(full);
  GHashTableIter it;
  gpointer key;
  g_hash_table_iter_init(&it, forms);
  while(g_hash_table_iter_next(&it, &key, NULL))
  {
    dt_masks_form_t *f = key;
    if(!strcmp(f->name, full))
      g_snprintf(f->name, sizeof(f->name), "%s%s", _MASK_PREFIX, to);
    else if(!strncmp(f->name, full, n) && !strncmp(f->name + n, " #", 2))
    {
      gchar *rest = g_strdup(f->name + n);
      g_snprintf(f->name, sizeof(f->name), "%s%s%s", _MASK_PREFIX, to, rest);
      g_free(rest);
    }
  }
  g_hash_table_destroy(forms);
  g_free(full);
  if(ranged) g_snprintf(ranged->name, sizeof(ranged->name), "%s%s", _RANGES_PREFIX, grp->name);
  if(channels) g_snprintf(channels->name, sizeof(channels->name), "%s%s", _CHANNELS_PREFIX, grp->name);
  gchar *old_hm = g_strdup_printf("%s%s%s#", _HSL_MASK_PREFIX, _MASK_PREFIX, name);
  gchar *old_hc = g_strdup_printf("%s%s%s#", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, name);
  const size_t hm_len = strlen(old_hm), hc_len = strlen(old_hc);
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
  {
    dt_masks_form_t *f = l->data;
    if(!(f->type & DT_MASKS_GROUP)) continue;
    if(g_str_has_prefix(f->name, old_hm))
    {
      gchar *suffix = g_strdup(f->name + hm_len);
      g_snprintf(f->name, sizeof(f->name), "%s%s#%s", _HSL_MASK_PREFIX, grp->name, suffix);
      g_free(suffix);
    }
    else if(g_str_has_prefix(f->name, old_hc))
    {
      gchar *suffix = g_strdup(f->name + hc_len);
      g_snprintf(f->name, sizeof(f->name), "%s%s%s#%s", _CHANNELS_PREFIX, _HSL_CHAN_PREFIX, to, suffix);
      g_free(suffix);
    }
  }
  g_free(old_hm);
  g_free(old_hc);
  gboolean recorded = FALSE;
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    const char *tag = _mask_instance_tag(m, name);
    if(!tag) continue;
    gchar *renamed = tag[0] ? g_strdup_printf("%s#%s", to, tag) : g_strdup(to);
    g_strlcpy(m->multi_name, renamed, sizeof(m->multi_name));
    g_free(renamed);
    // the first carries the renamed shapes into the history with it
    if(!recorded) dt_dev_add_masks_history_item_ext(&_s.dev, m, m->enabled, TRUE);
    else dt_dev_add_history_item_ext(&_s.dev, m, m->enabled, TRUE);
    recorded = TRUE;
  }
  if(!recorded) _record_unused_mask(grp->formid);
  return TRUE;
}

// the app's instance of the tone equalizer that places the zones
// (manifest.ts, "toneequal#zone placement")
#define _ZONE_PLACEMENT_OP "toneequal"
#define _ZONE_PLACEMENT_NAME "zone placement"

// the pipe caches what modules that ran put out; the mask instances' input
// is that of the last one to run up to the anchor, which may be switched off
// itself. reader, if asked for, gets the first module on that runs after it
static dt_dev_pixelpipe_iop_t *_stage_piece(const _stage_t stage, const dt_iop_module_t *anchor,
                                            const dt_iop_module_t *placement, const dt_iop_module_t *ashift,
                                            const dt_iop_module_t *negadoctor, dt_iop_module_t **reader)
{
  dt_dev_pixelpipe_iop_t *piece = NULL;
  GList *n = _s.ppipe.nodes;
  for(; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *pc = n->data;
    if(stage == _STAGE_TONEMAPPER)
    {
      if(pc->enabled && (!g_strcmp0(pc->module->op, "sigmoid") || !g_strcmp0(pc->module->op, "agx")
                         || !g_strcmp0(pc->module->op, "filmicrgb")
                         || !g_strcmp0(pc->module->op, "colorout")))
        break;
    }
    else if(placement && placement->enabled)
    {
      if(pc->module == placement) break;
    }
    else if(stage == _STAGE_ASHIFT)
    {
      if(pc->module->iop_order >= ashift->iop_order) break;
    }
    else if(stage == _STAGE_NEGADOCTOR)
    {
      if(pc->module->iop_order >= negadoctor->iop_order) break;
    }
    else if(stage == _STAGE_RGB_INPUT || stage == _STAGE_LAB_INPUT)
    {
      if(pc->module == anchor) break;
    }
    else if(stage == _STAGE_COLORMAPPING || stage == _STAGE_TEMPERATURE || stage == _STAGE_CHECKER_INPUT
            || stage == _STAGE_RETOUCH_IN || stage == _STAGE_HSL_IN)
    {
      // the anchor is the module itself: its input, not its output
      if(pc->module->iop_order >= anchor->iop_order) break;
    }
    else if(pc->module->iop_order > anchor->iop_order)
      break;
    if(pc->enabled) piece = pc;
  }
  if(reader)
  {
    *reader = NULL;
    for(; n && !*reader; n = g_list_next(n))
    {
      dt_dev_pixelpipe_iop_t *pc = n->data;
      if(pc->enabled) *reader = pc->module;
    }
  }
  return piece;
}

static gboolean _working_at_module(_working_t *w, const _stage_t stage, dt_iop_module_t *anchor, char **err)
{
  if(!anchor) anchor = dt_iop_get_module_by_op_priority(_s.dev.iop, _MASK_ANCHOR, 0);
  // without a placement, what is unplaced is the anchor's output
  dt_iop_module_t *placement = stage == _STAGE_UNPLACED ? session_find_named(_ZONE_PLACEMENT_OP, _ZONE_PLACEMENT_NAME) : NULL;
  dt_iop_module_t *ashift = stage == _STAGE_ASHIFT ? dt_iop_get_module_by_op_priority(_s.dev.iop, "ashift", 0) : NULL;
  dt_iop_module_t *negadoctor = stage == _STAGE_NEGADOCTOR
    ? dt_iop_get_module_by_op_priority(_s.dev.iop, "negadoctor", 0) : NULL;
  if(stage == _STAGE_ASHIFT) anchor = ashift;
  if(stage == _STAGE_NEGADOCTOR) anchor = negadoctor;
  if(stage == _STAGE_COLORMAPPING) anchor = dt_iop_get_module_by_op_priority(_s.dev.iop, "colormapping", 0);
  if(stage == _STAGE_TEMPERATURE) anchor = dt_iop_get_module_by_op_priority(_s.dev.iop, "temperature", 0);
  // the fill and blur instance's output, as darktable's picker reads a
  // retouch module's (the base instance's before there is one)
  // and its input, which its color limit reads
  if(stage == _STAGE_RETOUCH || stage == _STAGE_RETOUCH_IN)
  {
    anchor = masks_fill_instance(_retouch_layer);
    if(!anchor) anchor = masks_fill_instance(0);
    if(!anchor) anchor = dt_iop_get_module_by_op_priority(_s.dev.iop, "retouch", 0);
  }
  _stage_t eff_stage = stage;
  if(stage == _STAGE_HSL_IN)
  {
    const int slot = _hsl_stage_layer + 1;
    dt_iop_module_t *target = _hsl_find_instance("colorharmonizer", _hsl_stage_mask, slot, FALSE);
    if(!target) target = _hsl_find_instance("colorbalancergb", _hsl_stage_mask, slot, FALSE);
    if(target)
      anchor = target;
    else if(_hsl_stage_mask)
    {
      anchor = dt_iop_get_module_by_op_priority(_s.dev.iop, _MASK_ANCHOR, 0);
      eff_stage = _STAGE_ANCHOR;
    }
    else
      anchor = dt_iop_get_module_by_op_priority(_s.dev.iop, _MASK_ANCHOR, 0);
  }
  if(!anchor || !session_ppipe_ready(err))
  {
    if(!*err) *err = g_strdup("no anchor module to sample at");
    return FALSE;
  }
  int pw = 0, ph = 0;
  dt_dev_pixelpipe_get_dimensions(&_s.ppipe, &_s.dev, _s.ppipe.iwidth, _s.ppipe.iheight, &pw, &ph);
  // line detection finds too few lines at the masks' size
  const double scale = fmin(1.0, (stage == _STAGE_ASHIFT ? 1600.0 : 768.0) / MAX(pw, ph));
  dt_dev_pixelpipe_iop_t *piece = NULL;
  float *data = NULL;
  dt_iop_buffer_dsc_t *dsc = NULL;
  dt_iop_roi_t roi = { 0 };
  // on the GPU, darktable keeps a module's output in the pipe cache only
  // as the input of the last edited module (patches/darktable-engine.patch,
  // important_input), so the module that reads the sampled image stands in
  // for it during the render
  dt_iop_module_t *reader = NULL;
  _stage_piece(eff_stage, anchor, placement, ashift, negadoctor, &reader);
  dt_iop_module_t *last = _s.dev.history_last_module;
  // Upright, analysis of module inputs, and both retouch pickers use a producer's
  // region, which can start away from the origin after a crop.
  const gboolean allow_offset = stage == _STAGE_ASHIFT || stage == _STAGE_RETOUCH
                                || stage == _STAGE_RETOUCH_IN || stage == _STAGE_RGB_INPUT
                                || stage == _STAGE_LAB_INPUT;
  // a render served from the cache leaves pieces made since (a new
  // instance remakes them all) with no region and their output uncached,
  // and the others with the region of the last render that ran them, such
  // as a zoomed mask_map's: the second pass makes them run
  for(int pass = 0; pass < 2 && !data; pass++)
  {
    // force the producer to run when accepting offsets, so a previous
    // zoomed render's region cannot be mistaken for this sample's
    if(pass || allow_offset)
    {
      if(!piece) piece = _stage_piece(eff_stage, anchor, placement, ashift, negadoctor, NULL);
      if(piece) dt_dev_pixelpipe_cache_invalidate_later(&_s.ppipe, piece->module->iop_order, "working ");
    }
    _s.ppipe.changed = DT_DEV_PIPE_UNCHANGED;
    if(reader) _s.dev.history_last_module = reader;
    session_flip_current(&_s.ppipe, scale);
    const int failed = dt_dev_pixelpipe_process(&_s.ppipe, &_s.dev, 0, 0, MAX(1, floor(scale * pw)),
                                                MAX(1, floor(scale * ph)), scale, DT_DEVICE_NONE);
    _s.dev.history_last_module = last;
    if(failed)
    {
      *err = g_strdup("the sample render failed");
      return FALSE;
    }
    piece = _stage_piece(eff_stage, anchor, placement, ashift, negadoctor, NULL);
    if(!piece)
    {
      *err = g_strdup("nothing runs before the anchor");
      return FALSE;
    }
    roi = piece->processed_roi_out;
    // only the whole image at this render's scale: another region's output
    // can still be in the cache, and points outside it are clamped to its
    // edges (the range map's stripes)
    // mask maps still need an image starting at the origin
    // white balance reads the sensor's data, which is scaled only after demosaic
    const gboolean whole = stage == _STAGE_TEMPERATURE ? roi.x == 0 && roi.y == 0
      : (allow_offset || (roi.x == 0 && roi.y == 0)) && fabs(roi.scale - scale) < 1e-6 * scale;
    const size_t size = (size_t)roi.width * roi.height
      * (stage == _STAGE_TEMPERATURE ? piece->dsc_out.channels : 4) * sizeof(float);
    const dt_hash_t hash = dt_dev_pixelpipe_cache_hash(&roi, &_s.ppipe, piece->module->position);
    data = NULL;
    dsc = NULL;
    if(whole && size && dt_dev_pixelpipe_cache_available(&_s.ppipe, hash, size))
      dt_dev_pixelpipe_cache_get(&_s.ppipe, hash, size, (void **)&data, &dsc, NULL, FALSE);
  }
  if(!data || !dsc || (stage != _STAGE_TEMPERATURE && dsc->channels != 4) || dsc->datatype != TYPE_FLOAT)
  {
    *err = g_strdup("the working-space image is not at hand");
    return FALSE;
  }
  if(stage == _STAGE_TEMPERATURE)
  {
    w->data = data;
    w->roi = roi;
    w->pw = pw;
    w->ph = ph;
    w->piece = piece;
    w->dsc = dsc;
    return TRUE;
  }
  // with nothing in RGB after it, colorin hands on Lab: a JPEG or TIFF has
  // no RGB module on ahead of the anchor. the mask instances get it as the
  // work profile's RGB, which darktable converts their input to, so it is
  // read that way. the conversion is kept until the next one
  static float *converted = NULL;
  static dt_iop_buffer_dsc_t converted_dsc;
  if(stage == _STAGE_COLORMAPPING || stage == _STAGE_LAB_INPUT)
  {
    // Keep Lab inputs as the producer handed them on. If the producer was
    // in RGB, convert it to Lab as the pixelpipe does for these modules.
    if(dsc->cst == IOP_CS_RGB)
    {
      if(converted) dt_free_align(converted);
      converted = dt_alloc_align_float((size_t)4 * roi.width * roi.height);
      if(!converted)
      {
        *err = g_strdup("out of memory for the working-space image");
        return FALSE;
      }
      dt_iop_colorspace_type_t cst = IOP_CS_RGB;
      dt_ioppr_transform_image_colorspace(stage == _STAGE_LAB_INPUT ? anchor : piece->module,
                                          data, converted, roi.width, roi.height, IOP_CS_RGB, IOP_CS_LAB,
                                          &cst, dt_ioppr_get_pipe_work_profile_info(&_s.ppipe));
      if(stage == _STAGE_LAB_INPUT && cst != IOP_CS_LAB)
      {
        *err = g_strdup("could not convert the module input to Lab");
        return FALSE;
      }
      converted_dsc = *dsc;
      converted_dsc.cst = IOP_CS_LAB;
      data = converted;
      dsc = &converted_dsc;
    }
    if(dsc->cst != IOP_CS_LAB)
    {
      *err = g_strdup_printf("the image is not in Lab at %s input", anchor->op);
      return FALSE;
    }
    w->data = data;
    w->roi = roi;
    w->pw = pw;
    w->ph = ph;
    w->piece = piece;
    w->dsc = dsc;
    return TRUE;
  }
  if(stage != _STAGE_ASHIFT && dsc->cst == IOP_CS_LAB)
  {
    if(converted) dt_free_align(converted);
    converted = dt_alloc_align_float((size_t)4 * roi.width * roi.height);
    if(!converted)
    {
      *err = g_strdup("out of memory for the working-space image");
      return FALSE;
    }
    dt_iop_colorspace_type_t cst = IOP_CS_LAB;
    dt_ioppr_transform_image_colorspace(piece->module, data, converted, roi.width, roi.height, IOP_CS_LAB,
                                        IOP_CS_RGB, &cst, dt_ioppr_get_pipe_work_profile_info(&_s.ppipe));
    converted_dsc = *dsc;
    converted_dsc.cst = IOP_CS_RGB;
    data = converted;
    dsc = &converted_dsc;
  }
  if(stage != _STAGE_ASHIFT && dsc->cst != IOP_CS_RGB)
  {
    *err = g_strdup("the image is not in RGB at the mask stage");
    return FALSE;
  }
  // ahead of colorin there is no working profile, nor need of one: line
  // detection reads the camera's RGB as it is
  if(stage != _STAGE_ASHIFT && stage != _STAGE_CHECKER_INPUT && stage != _STAGE_CHECKER_OUTPUT
     && stage != _STAGE_RGB_INPUT
     && !dt_develop_blendif_init_masking_profile(piece, &w->profile, DEVELOP_BLEND_CS_RGB_SCENE))
  {
    *err = g_strdup("no masking profile");
    return FALSE;
  }
  w->data = data;
  w->roi = roi;
  w->pw = pw;
  w->ph = ph;
  w->piece = piece;
  w->dsc = dsc;
  return TRUE;
}

static gboolean _working_at(_working_t *w, const _stage_t stage, char **err)
{
  return _working_at_module(w, stage, NULL, err);
}

gboolean masks_working_checker(_working_t *w, dt_iop_module_t *module, gboolean output, char **err)
{
  return _working_at_module(w, output ? _STAGE_CHECKER_OUTPUT : _STAGE_CHECKER_INPUT, module, err);
}

gboolean masks_working(_working_t *w, char **err)
{
  return _working_at(w, _STAGE_ANCHOR, err);
}

// color mapping's input, in Lab: what its acquire buttons analyze
gboolean masks_working_colormapping(_working_t *w, char **err)
{
  return _working_at(w, _STAGE_COLORMAPPING, err);
}

// points of the shown image (pairs, 0-1) as pixels of the working buffer
void masks_to_working(const _working_t *w, float *pts, const size_t n)
{
  for(size_t k = 0; k < n; k++)
  {
    pts[2 * k] *= w->pw;
    pts[2 * k + 1] *= w->ph;
  }
  dt_dev_distort_backtransform_plus(&_s.dev, &_s.ppipe, w->piece->module->iop_order,
                                    DT_DEV_TRANSFORM_DIR_FORW_EXCL, pts, n);
  for(size_t k = 0; k < n; k++)
  {
    pts[2 * k] = pts[2 * k] * w->roi.scale - w->roi.x;
    pts[2 * k + 1] = pts[2 * k + 1] * w->roi.scale - w->roi.y;
  }
}

// a working-space pixel's luminance and JzCzhz, as the blend code sees them
void masks_blend_values(const _working_t *w, const float *rgb_in, float *Y, dt_aligned_pixel_t JzCzhz)
{
  dt_aligned_pixel_t rgb = { rgb_in[0], rgb_in[1], rgb_in[2], 0.0f };
  const dt_iop_order_iccprofile_info_t *pr = &w->profile;
  *Y = dt_ioppr_get_rgb_matrix_luminance(rgb, pr->matrix_in, pr->lut_in, pr->unbounded_coeffs_in,
                                         pr->lutsize, pr->nonlinearlut);
  dt_aligned_pixel_t XYZ, JzAzBz;
  dt_ioppr_rgb_matrix_to_xyz(rgb, XYZ, pr->matrix_out_transposed, pr->lut_in, pr->unbounded_coeffs_in,
                             pr->lutsize, pr->nonlinearlut);
  dt_XYZ_2_JzAzBz(XYZ, JzAzBz);
  dt_JzAzBz_2_JzCzhz(JzAzBz, JzCzhz);
}

// darktable's scene-referred input channels, by the names its parametric
// mask tabs give them; a parametric component holds any of them
#define _N_CHANS 7
#define _HZ_CHAN 6
static const struct { const char *name; int ch; } _chans[_N_CHANS] = {
  { "g", DEVELOP_BLENDIF_GRAY_in }, { "R", DEVELOP_BLENDIF_RED_in }, { "G", DEVELOP_BLENDIF_GREEN_in },
  { "B", DEVELOP_BLENDIF_BLUE_in }, { "Jz", DEVELOP_BLENDIF_Jz_in }, { "Cz", DEVELOP_BLENDIF_Cz_in },
  { "hz", DEVELOP_BLENDIF_hz_in },
};

// a working-space pixel's value in each of _chans
static void _chan_values(const _working_t *w, const float *rgb, float v[_N_CHANS])
{
  float Y;
  dt_aligned_pixel_t JzCzhz;
  masks_blend_values(w, rgb, &Y, JzCzhz);
  v[0] = Y;
  for(int c = 0; c < 3; c++) v[1 + c] = rgb[c];
  for(int c = 0; c < 3; c++) v[4 + c] = JzCzhz[c];
}

// a hue's opposite, half way round
static inline float _hue_flip(const float h)
{
  return h < 0.5f ? h + 0.5f : h - 0.5f;
}

// the values at a point of the shown image (a few pixels across, as a
// picker's box), or over a box of it {x0, y0, x1, y1}; with each channel
// of _chans's least, mean and most, for the parametric mask's pickers;
// read at the mask instances' input, or at another stage
gboolean masks_sample(const float x, const float y, JsonArray *box, const _stage_t stage, JsonBuilder *b,
                      char **err)
{
  _working_t w;
  if(!_working_at(&w, stage, err)) return FALSE;
  const dt_iop_roi_t roi = w.roi;
  const float *data = w.data;
  int i0, j0, i1, j1;
  if(box && json_array_get_length(box) == 4)
  {
    // the box's corners may land skewed in the working buffer (rotated,
    // distorted); what they span
    float p[8];
    for(int k = 0; k < 4; k++)
    {
      p[2 * k] = json_array_get_double_element(box, k & 1 ? 2 : 0);
      p[2 * k + 1] = json_array_get_double_element(box, k & 2 ? 3 : 1);
    }
    masks_to_working(&w, p, 4);
    float lo[2] = { FLT_MAX, FLT_MAX }, hi[2] = { -FLT_MAX, -FLT_MAX };
    for(int k = 0; k < 4; k++)
      for(int c = 0; c < 2; c++)
      {
        lo[c] = fminf(lo[c], p[2 * k + c]);
        hi[c] = fmaxf(hi[c], p[2 * k + c]);
      }
    i0 = (int)lo[0];
    j0 = (int)lo[1];
    i1 = (int)hi[0];
    j1 = (int)hi[1];
  }
  else
  {
    float p[2] = { x, y };
    masks_to_working(&w, p, 1);
    i0 = (int)p[0] - 2;
    j0 = (int)p[1] - 2;
    i1 = (int)p[0] + 2;
    j1 = (int)p[1] + 2;
  }
  i0 = MAX(i0, 0);
  j0 = MAX(j0, 0);
  i1 = MIN(i1, roi.width - 1);
  j1 = MIN(j1, roi.height - 1);

  // what white balance's picker reads (temperature.c, color_picker_apply): the
  // sensor's channels ahead of the module, which no other value here describes
  if(stage == _STAGE_TEMPERATURE)
  {
    if(i1 < i0 || j1 < j0)
    {
      *err = g_strdup("the point is outside the image");
      return FALSE;
    }
    const int pbox[4] = { i0, j0, i1 + 1, j1 + 1 };
    lib_colorpicker_stats pick;
    dt_color_picker_helper(w.dsc, w.data, &w.roi, pbox, TRUE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
    for(int k = 0; k < 6; k++)
      masks_add_num(b, (const char *[]){ "luminance", "ev", "jz", "chroma", "hue", "ucsHue" }[k], 0.0f);
    json_builder_set_member_name(b, "channels");
    json_builder_begin_object(b);
    json_builder_end_object(b);
    json_builder_set_member_name(b, "picker");
    json_builder_begin_object(b);
    const char *stat[] = { "min", "mean", "max" };
    const int at[] = { DT_PICK_MIN, DT_PICK_MEAN, DT_PICK_MAX };
    for(int k = 0; k < 3; k++)
    {
      json_builder_set_member_name(b, stat[k]);
      json_builder_begin_array(b);
      for(int c = 0; c < 3; c++) json_builder_add_double_value(b, isfinite(pick[at[k]][c]) ? pick[at[k]][c] : 0.0);
      json_builder_end_array(b);
    }
    // the mean of a 4-color sensor's fourth channel
    masks_add_num(b, "fourth", isfinite(pick[DT_PICK_MEAN][3]) ? pick[DT_PICK_MEAN][3] : 0.0f);
    json_builder_end_object(b);
    return TRUE;
  }

  dt_aligned_pixel_t rgb = { 0.0f };
  float lo[_N_CHANS], hi[_N_CHANS], sum[_N_CHANS] = { 0.0f };
  // hue seen from its opposite too, for a spread across 0/1; and its
  // circular mean
  float flo = FLT_MAX, fhi = -FLT_MAX, hs = 0.0f, hc = 0.0f;
  for(int c = 0; c < _N_CHANS; c++)
  {
    lo[c] = FLT_MAX;
    hi[c] = -FLT_MAX;
  }
  int n = 0;
  for(int j = j0; j <= j1; j++)
    for(int i = i0; i <= i1; i++)
    {
      const float *px = data + 4 * ((size_t)j * roi.width + i);
      float v[_N_CHANS];
      _chan_values(&w, px, v);
      for(int c = 0; c < 3; c++) rgb[c] += px[c];
      for(int c = 0; c < _N_CHANS; c++)
      {
        lo[c] = fminf(lo[c], v[c]);
        hi[c] = fmaxf(hi[c], v[c]);
        sum[c] += v[c];
      }
      const float f = _hue_flip(v[_HZ_CHAN]);
      flo = fminf(flo, f);
      fhi = fmaxf(fhi, f);
      hs += sinf(2.0f * M_PI * v[_HZ_CHAN]);
      hc += cosf(2.0f * M_PI * v[_HZ_CHAN]);
      n++;
    }
  if(!n)
  {
    *err = g_strdup("the point is outside the image");
    return FALSE;
  }
  for(int c = 0; c < 3; c++) rgb[c] /= n;
  float Y;
  dt_aligned_pixel_t JzCzhz;
  masks_blend_values(&w, rgb, &Y, JzCzhz);
  masks_add_num(b, "luminance", Y);
  masks_add_num(b, "ev", log2f(fmaxf(Y, 1e-6f)));
  masks_add_num(b, "jz", JzCzhz[0]);
  masks_add_num(b, "chroma", JzCzhz[1]);
  masks_add_num(b, "hue", JzCzhz[2]);
  const dt_iop_order_iccprofile_info_t *work_profile = dt_ioppr_get_pipe_work_profile_info(&_s.ppipe);
  float ucs_hue = JzCzhz[2];
  if(work_profile)
  {
    const dt_aligned_pixel_t px_rgb = { fmaxf(rgb[0], 0.0f), fmaxf(rgb[1], 0.0f), fmaxf(rgb[2], 0.0f), 0.0f };
    dt_aligned_pixel_t px_JCH;
    const float L_white = Y_to_dt_UCS_L_star(1.0f);
    dt_ioppr_rgb_matrix_to_dt_UCS_JCH(px_rgb, px_JCH, work_profile->matrix_in_transposed, L_white);
    ucs_hue = (px_JCH[2] + M_PI_F) / DT_2PI_F;
    if(ucs_hue < 0.0f) ucs_hue += 1.0f;
    if(ucs_hue >= 1.0f) ucs_hue -= 1.0f;
  }
  masks_add_num(b, "ucsHue", ucs_hue);

  json_builder_set_member_name(b, "channels");
  json_builder_begin_object(b);
  for(int c = 0; c < _N_CHANS; c++)
  {
    float mn = lo[c], mx = hi[c], mean = sum[c] / n;
    if(c == _HZ_CHAN)
    {
      const float m = atan2f(hs, hc) / (2.0f * M_PI);
      mean = m < 0.0f ? m + 1.0f : m;
      // hues either side of 0/1 span less seen from the opposite side, as
      // blend_gui.c's picker takes them: then the least is above the most
      if(fhi - flo < mx - mn && flo < 0.5f && fhi > 0.5f)
      {
        mn = _hue_flip(flo);
        mx = _hue_flip(fhi);
      }
    }
    json_builder_set_member_name(b, _chans[c].name);
    json_builder_begin_object(b);
    masks_add_num(b, "min", mn);
    masks_add_num(b, "mean", mean);
    masks_add_num(b, "max", mx);
    json_builder_end_object(b);
  }
  json_builder_end_object(b);
  // negadoctor's pickers read the box as darktable's do, denoised: a raw
  // pixel's noise can read below zero, which its densities take for an
  // infinite one
  if(stage == _STAGE_NEGADOCTOR || stage == _STAGE_RETOUCH)
  {
    const int pbox[4] = { i0, j0, i1 + 1, j1 + 1 };
    lib_colorpicker_stats pick;
    dt_color_picker_helper(w.dsc, w.data, &w.roi, pbox, TRUE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
    json_builder_set_member_name(b, "picker");
    json_builder_begin_object(b);
    const char *stat[] = { "min", "mean", "max" };
    const int at[] = { DT_PICK_MIN, DT_PICK_MEAN, DT_PICK_MAX };
    for(int k = 0; k < 3; k++)
    {
      json_builder_set_member_name(b, stat[k]);
      json_builder_begin_array(b);
      for(int c = 0; c < 3; c++) json_builder_add_double_value(b, pick[at[k]][c]);
      json_builder_end_array(b);
    }
    json_builder_end_object(b);
  }
  return TRUE;
}

// Use the picker box in the final image and map it to the module input, as
// dt_color_picker_backtransform_box() and dt_color_picker_box() do.
static gboolean _picker_box(const _working_t *w, const dt_iop_module_t *module,
                              const float area[4], int box[4])
{
  const float left = area[0] * w->pw;
  const float top = area[1] * w->ph;
  const float right = area[2] * w->pw;
  const float bottom = area[3] * w->ph;
  DT_ALIGNED_ARRAY float corners[8] = { left, top, right, bottom, right, top, left, bottom };
  if(!dt_dev_distort_backtransform_plus(&_s.dev, &_s.ppipe, 0, DT_DEV_TRANSFORM_DIR_ALL, corners, 4))
    return FALSE;
  for(int i = 0; i < 8; i += 2)
  {
    corners[i] = CLAMP(corners[i], 0.f, (float)_s.ppipe.iwidth);
    corners[i + 1] = CLAMP(corners[i + 1], 0.f, (float)_s.ppipe.iheight);
  }
  if(!dt_dev_distort_transform_plus(&_s.dev, &_s.ppipe, module->iop_order,
                                    DT_DEV_TRANSFORM_DIR_BACK_EXCL, corners, 4))
    return FALSE;

  const int extent[2] = { w->roi.width, w->roi.height };
  const int origin[2] = { w->roi.x, w->roi.y };
  for(int axis = 0; axis < 2; axis++)
  {
    // Order the coordinates along each axis, then average the two at each edge.
    float values[4];
    for(int i = 0; i < 4; i++)
    {
      const float value = corners[2 * i + axis];
      if(!isfinite(value)) return FALSE;
      int j = i;
      for(; j > 0 && values[j - 1] > value; j--) values[j] = values[j - 1];
      values[j] = value;
    }
    const float start = .5f * (values[0] + values[1]) * w->roi.scale - origin[axis];
    const float end = .5f * (values[2] + values[3]) * w->roi.scale - origin[axis];
    if(start >= extent[axis] || end < 0.f) return FALSE;
    box[axis] = CLAMP((int)start, 0, extent[axis] - 1);
    box[axis + 2] = CLAMP((int)end, box[axis] + 1, extent[axis]);
  }
  return TRUE;
}

static gboolean _default_picker_box(const _working_t *w, const dt_iop_module_t *module, int box[4])
{
  const float area[4] = { .02f, .02f, .98f, .98f };
  return _picker_box(w, module, area, box);
}

gboolean masks_exposure_pick(dt_iop_module_t *target, const float area[4], float lightness, JsonBuilder *b, char **err)
{
  gboolean (*pick)(dt_iop_module_t *, const float *, const dt_iop_order_iccprofile_info_t *, float, float *) = NULL;
  if(!target->enabled || !target->so->module
     || !g_module_symbol(target->so->module, "immage_exposure_pick", (gpointer *)&pick))
  {
    *err = g_strdup("exposure picker is unavailable");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("exposure picker area is outside the module input");
    return FALSE;
  }
  lib_colorpicker_stats stats;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, TRUE, stats, w.dsc->cst, IOP_CS_NONE, NULL);
  float values[4];
  if(!pick(target, stats[DT_PICK_MEAN], dt_ioppr_get_pipe_input_profile_info(&_s.ppipe), lightness, values))
  {
    *err = g_strdup("exposure could not calculate area mapping");
    return FALSE;
  }
  const char *names[] = { "input_lightness", "output_lightness", "exposure", "black" };
  for(int i = 0; i < 4; i++)
  {
    if(isfinite(values[i])) masks_add_num(b, names[i], values[i]);
    else
    {
      json_builder_set_member_name(b, names[i]);
      json_builder_add_null_value(b);
    }
  }
  return TRUE;
}

gboolean masks_exposure_info(dt_iop_module_t *target, JsonBuilder *b, char **err)
{
  float (*bias)(dt_iop_module_t *) = NULL;
  float (*computed)(dt_iop_module_t *, dt_dev_pixelpipe_iop_t *) = NULL;
  if(!target->so->module
     || !g_module_symbol(target->so->module, "immage_exposure_highlight_bias", (gpointer *)&bias)
     || !g_module_symbol(target->so->module, "immage_exposure_computed", (gpointer *)&computed))
  {
    *err = g_strdup("exposure diagnostics are unavailable");
    return FALSE;
  }
  masks_add_num(b, "highlight_bias", bias(target));
  double mode;
  if(!session_read_field(target, "mode", FALSE, &mode, err)) return FALSE;
  float ev = NAN;
  if(target->enabled && mode == 1)
  {
    _working_t w;
    if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
    dt_dev_pixelpipe_iop_t *piece = session_piece(&_s.ppipe, target);
    if(piece) ev = computed(target, piece);
  }
  if(isfinite(ev)) masks_add_num(b, "computed_ec", ev);
  else
  {
    json_builder_set_member_name(b, "computed_ec");
    json_builder_add_null_value(b);
  }
  return TRUE;
}

// AgX's "auto tune levels" (agx.c, _apply_auto_tune_exposure): its input
// over darktable's default picker box, 2% in from each edge (lib.c,
// dt_lib_colorpicker_reset_box_area), denoised as its picker asks, and
// the darkest and brightest channel as black and white relative exposure
gboolean masks_agx_auto(dt_iop_module_t *target, const float area[4], gboolean pivot, JsonBuilder *b, char **err)
{
  dt_iop_module_t *agx = target ? target : session_module("agx", err);
  if(!agx) return FALSE;
  if(!agx->enabled)
  {
    *err = g_strdup("auto tune needs the AgX tone mapper");
    return FALSE;
  }
  double scaling = 0.0;
  if(!session_read_field(agx, "dynamic_range_scaling", FALSE, &scaling, err)) return FALSE;
  _working_t w;
  if(target ? !_working_at_module(&w, _STAGE_RGB_INPUT, target, err)
            : !_working_at(&w, _STAGE_TONEMAPPER, err)) return FALSE;
  int box[4] = { (int)(0.02f * w.roi.width), (int)(0.02f * w.roi.height),
                       (int)(0.98f * w.roi.width), (int)(0.98f * w.roi.height) };
  if(target && !(area ? _picker_box(&w, target, area, box) : _default_picker_box(&w, target, box)))
  {
    *err = g_strdup("AgX auto tune area is outside the module input");
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, TRUE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  if(pivot)
  {
    gboolean (*pick_pivot)(const dt_iop_module_t *, dt_aligned_pixel_t,
                           const dt_iop_order_iccprofile_info_t *, float *, float *) = NULL;
    const dt_iop_order_iccprofile_info_t *profile = dt_ioppr_get_pipe_work_profile_info(&_s.ppipe);
    float x, y;
    if(!agx->so->module || !g_module_symbol(agx->so->module, "immage_agx_pick_pivot", (gpointer *)&pick_pivot)
       || !pick_pivot(agx, pick[DT_PICK_MEAN], profile, &x, &y))
    {
      *err = g_strdup("AgX could not calculate the pivot");
      return FALSE;
    }
    masks_add_num(b, "pivot_x", x);
    masks_add_num(b, "pivot_y", y);
  }
  const float black = fminf(pick[DT_PICK_MIN][0], fminf(pick[DT_PICK_MIN][1], pick[DT_PICK_MIN][2]));
  const float white = fmaxf(pick[DT_PICK_MAX][0], fmaxf(pick[DT_PICK_MAX][1], pick[DT_PICK_MAX][2]));
  // agx.c's _epsilon
  const float eps = 1e-6f;
  masks_add_num(b, "black_ev", CLAMPF(log2f(fmaxf(eps, black) / 0.18f) * (1.f + scaling), -20.f, -0.1f));
  masks_add_num(b, "white_ev", CLAMPF(log2f(fmaxf(eps, white) / 0.18f) * (1.f + scaling), 0.1f, 20.f));
  return TRUE;
}

gboolean masks_filmic_pick(dt_iop_module_t *target, const float area[4], int mode, JsonBuilder *b, char **err)
{
  void (*pick_levels)(const dt_iop_module_t *, const float *, const float *, const float *,
                      const dt_iop_order_iccprofile_info_t *, int, float *) = NULL;
  if(!target->enabled || !target->so->module
     || !g_module_symbol(target->so->module, "immage_filmic_pick", (gpointer *)&pick_levels))
  {
    *err = g_strdup("Filmic picker unavailable");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!(area ? _picker_box(&w, target, area, box) : _default_picker_box(&w, target, box)))
  {
    *err = g_strdup("Filmic picker area is outside module input");
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, TRUE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  const dt_iop_order_iccprofile_info_t *profile = dt_ioppr_get_pipe_work_profile_info(&_s.ppipe);
  float values[4];
  pick_levels(target, pick[DT_PICK_MEAN], pick[DT_PICK_MIN], pick[DT_PICK_MAX], profile, mode, values);
  const char *paths[] = { "grey_point_source", "black_point_source", "white_point_source", "output_power" };
  for(int k = 0; k < 4; k++) masks_add_num(b, paths[k], values[k]);
  return TRUE;
}

// RGB levels uses the pinned module's input and its active channel, matching
// rgblevels.c _auto_levels and color_picker_apply.
gboolean masks_rgblevels_pick(dt_iop_module_t *target, const float area[4], int channel, int mode,
                              JsonBuilder *b, char **err)
{
  typedef struct { int autoscale; dt_iop_rgb_norms_t preserve_colors; float levels[3][3]; } params_t;
  if(!target->enabled || target->params_size != sizeof(params_t))
  {
    *err = g_strdup("RGB levels unavailable");
    return FALSE;
  }
  const params_t *p = target->params;
  channel = p->autoscale ? channel : 0;
  float levels[3];
  memcpy(levels, p->levels[channel], sizeof(levels));
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4] = { 0, 0, w.roi.width, w.roi.height };
  float point_area[4];
  if(area && mode)
  {
    const float x = MIN(0.99999994f, .5f * (area[0] + area[2]));
    const float y = MIN(0.99999994f, .5f * (area[1] + area[3]));
    point_area[0] = point_area[2] = x;
    point_area[1] = point_area[3] = y;
    area = point_area;
  }
  if(area && !_picker_box(&w, target, area, box))
  {
    *err = g_strdup("RGB levels picker area is outside module input");
    return FALSE;
  }
  if(mode == 0)
  {
    // The pinned region scan includes both endpoints. A collapsed region
    // falls back to the full input, just as _get_selected_area does.
    if(area)
    {
      box[2] = MIN(box[2], w.roi.width - 1);
      box[3] = MIN(box[3], w.roi.height - 1);
      if(box[2] <= box[0] || box[3] <= box[1])
      {
        box[0] = box[1] = 0;
        box[2] = w.roi.width - 1;
        box[3] = w.roi.height - 1;
      }
      box[2]++;
      box[3]++;
    }
    const dt_iop_order_iccprofile_info_t *profile = dt_ioppr_get_pipe_work_profile_info(&_s.ppipe);
    float min = FLT_MAX, max = -FLT_MAX;
    const float *data = w.data;
    for(int y = box[1]; y < box[3]; y++)
      for(int x = box[0]; x < box[2]; x++)
      {
        const float *pixel = data + 4 * ((size_t)y * w.roi.width + x);
        const int count = !p->autoscale && p->preserve_colors == DT_RGB_NORM_NONE ? 3 : 1;
        for(int c = 0; c < count; c++)
        {
          const float v = p->autoscale ? pixel[channel]
            : p->preserve_colors == DT_RGB_NORM_NONE ? pixel[c]
            : dt_rgb_norm(pixel, p->preserve_colors, profile);
          if(v >= 0.f) { min = fminf(min, v); max = fmaxf(max, v); }
        }
      }
    levels[0] = CLAMP(min, 0.f, 1.f);
    levels[2] = CLAMP(max, 0.f, 1.f);
    levels[1] = (levels[0] + levels[2]) / 2.f;
  }
  else
  {
    lib_colorpicker_stats pick;
    const int x = (box[0] + box[2] - 1) / 2, y = (box[1] + box[3] - 1) / 2;
    const int point[4] = { x, y, x + 1, y + 1 };
    dt_color_picker_helper(w.dsc, w.data, &w.roi, point, TRUE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
    const float v = pick[DT_PICK_MEAN][0];
    if(mode == 1) levels[0] = v > levels[1] ? levels[1] - FLT_EPSILON : v;
    else if(mode == 2 && v >= levels[0] && v <= levels[2]) levels[1] = v;
    else if(mode == 3) levels[2] = v < levels[1] ? levels[1] + FLT_EPSILON : v;
  }
  for(int k = 0; k < 3; k++)
  {
    char path[32];
    g_snprintf(path, sizeof(path), "levels[%d][%d]", channel, k);
    masks_add_num(b, path, levels[k]);
  }
  return TRUE;
}

gboolean masks_toneequal_auto(dt_iop_module_t *target, gboolean contrast, JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("auto adjustment needs an enabled tone equalizer");
    return FALSE;
  }
  gboolean (*adjust)(const dt_dev_pixelpipe_iop_t *, const float *, const dt_iop_roi_t *, gboolean, float *) = NULL;
  if(!target->so->module || !g_module_symbol(target->so->module, "immage_toneequal_auto", (gpointer *)&adjust))
  {
    *err = g_strdup("tone equalizer auto adjustment is unavailable");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  // The RGB input stage invalidates the producer and downstream outputs, so
  // the target filter settings and input ROI were computed for this preview.
  const dt_dev_pixelpipe_iop_t *piece = session_piece(&_s.ppipe, target);
  float value;
  if(!piece || memcmp(&piece->processed_roi_in, &w.roi, sizeof(w.roi))
     || !adjust(piece, w.data, &w.roi, contrast, &value))
  {
    *err = g_strdup("tone equalizer could not calculate the auto adjustment");
    return FALSE;
  }
  masks_add_num(b, "value", value);
  return TRUE;
}

gboolean masks_toneequal_histogram(dt_iop_module_t *target, JsonBuilder *b, char **err)
{
  gboolean (*read_bins)(const dt_dev_pixelpipe_iop_t *, const float *, const dt_iop_roi_t *, int *, size_t) = NULL;
  if(!target->enabled || !target->so->module
     || !g_module_symbol(target->so->module, "immage_toneequal_histogram", (gpointer *)&read_bins))
  {
    *err = g_strdup("tone equalizer histogram is unavailable");
    return FALSE;
  }

  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  const dt_dev_pixelpipe_iop_t *piece = session_piece(&_s.ppipe, target);
  int bins[256];
  if(!piece || memcmp(&piece->processed_roi_in, &w.roi, sizeof(w.roi))
     || !read_bins(piece, w.data, &w.roi, bins, G_N_ELEMENTS(bins)))
  {
    *err = g_strdup("tone equalizer could not calculate the histogram");
    return FALSE;
  }

  json_builder_set_member_name(b, "bins");
  json_builder_begin_array(b);
  for(size_t i = 0; i < G_N_ELEMENTS(bins); i++) json_builder_add_int_value(b, bins[i]);
  json_builder_end_array(b);
  return TRUE;
}

gboolean masks_profilegamma_auto(dt_iop_module_t *target, const char *field, const float area[4],
                                 JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("auto tune needs an enabled input profile correction");
    return FALSE;
  }
  double mode, security;
  if(!session_read_field(target, "mode", FALSE, &mode, err)
     || !session_read_field(target, "security_factor", FALSE, &security, err))
    return FALSE;
  // PROFILEGAMMA_LOG is the only mode with the logarithmic Auto tune control.
  if(mode != 0.0)
  {
    *err = g_strdup("input profile auto tune needs logarithmic mode");
    return FALSE;
  }

  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!(area ? _picker_box(&w, target, area, box) : _default_picker_box(&w, target, box)))
  {
    *err = g_strdup("input profile picker area is outside the module input");
    return FALSE;
  }

  // profile_gamma.c uses the maximum channel of each RGB statistic, without
  // denoising. Individual black and white picks use the existing middle gray,
  // and the white pick uses the existing black exposure.
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  const gboolean pick_gray = !field || !strcmp(field, "grey_point");
  const gboolean pick_black = !field || !strcmp(field, "shadows_range");
  const gboolean pick_white = !field || !strcmp(field, "dynamic_range");
  double gray = 100.f * max3f(pick[DT_PICK_MEAN]);
  if(!pick_gray && !session_read_field(target, "grey_point", FALSE, &gray, err)) return FALSE;
  if(!isfinite(gray) || gray <= 0.0)
  {
    *err = g_strdup("input profile picker needs a valid middle gray");
    return FALSE;
  }
  if(field && pick_gray)
  {
    masks_add_num(b, "value", gray);
    return TRUE;
  }

  const float noise = powf(2.f, -16.f);
  const float safety = 1.f + (float)security / 100.f;
  const float black = max3f(pick[DT_PICK_MIN]);
  const float white = max3f(pick[DT_PICK_MAX]);
  const float black_ev = Log2Thres(black / ((float)gray / 100.f), noise) * safety;
  double shadows = black_ev;
  if(!pick_black && !session_read_field(target, "shadows_range", FALSE, &shadows, err)) return FALSE;
  const float dynamic_range = Log2Thres(white / ((float)gray / 100.f), noise) * safety - (float)shadows;
  if(!isfinite(shadows) || (pick_black && !isfinite(black))
     || (pick_white && (!isfinite(white) || !isfinite(dynamic_range))))
  {
    *err = g_strdup("input profile picker could not calculate the exposure range");
    return FALSE;
  }
  if(field) masks_add_num(b, "value", pick_black ? shadows : dynamic_range);
  else
  {
    masks_add_num(b, "grey_point", gray);
    masks_add_num(b, "shadows_range", shadows);
    masks_add_num(b, "dynamic_range", dynamic_range);
  }
  return TRUE;
}

gboolean masks_colorbalance_pick(dt_iop_module_t *target, const float area[4], const char *field,
                                 gboolean sample_hue, JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs enabled color balance rgb");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("color balance picker area is outside the module input");
    return FALSE;
  }
  const dt_iop_order_iccprofile_info_t *profile = dt_ioppr_get_pipe_current_profile_info(target, &_s.ppipe);
  if(!profile)
  {
    *err = g_strdup("no working profile for color balance picker");
    return FALSE;
  }

  const gboolean white = !strcmp(field, "white_fulcrum");
  const gboolean gray = !strcmp(field, "grey_fulcrum");
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  dt_aligned_pixel_t xyz_d50 = { 0 }, xyz_d65 = { 0 }, ych = { 0 };
  // Match colorbalancergb.c's pipe_RGB_to_Ych and color_picker_apply.
  dt_ioppr_rgb_matrix_to_xyz(pick[white ? DT_PICK_MAX : DT_PICK_MEAN], xyz_d50, profile->matrix_in_transposed,
                             profile->lut_in, profile->unbounded_coeffs_in,
                             profile->lutsize, profile->nonlinearlut);
  XYZ_D50_to_D65(xyz_d50, xyz_d65);
  XYZ_to_Ych(xyz_d65, ych);
  const float value = white ? log2f(ych[0]) : gray ? ych[0]
                            : rad2degf(get_hue_angle_from_Ych(ych)) + 30.f + (sample_hue ? 0.f : 180.f);
  const float chroma = ych[1] * ych[0];
  if(!isfinite(value) || (!white && !gray && !isfinite(chroma)))
  {
    *err = g_strdup("color balance picker could not calculate the requested value");
    return FALSE;
  }
  json_builder_set_member_name(b, "edit");
  json_builder_begin_object(b);
  if(white || gray) masks_add_num(b, field, value);
  else
  {
    char *chroma_field = g_strdup(field);
    chroma_field[strlen(field) - 1] = 'C';
    masks_add_num(b, field, value - 360.f * floorf(value / 360.f));
    masks_add_num(b, chroma_field, chroma);
    g_free(chroma_field);
  }
  json_builder_end_object(b);
  return TRUE;
}

gboolean masks_colorequal_pick(dt_iop_module_t *target, const float area[4], gboolean hue, JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs an enabled color equalizer");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("color equalizer picker area is outside the module input");
    return FALSE;
  }
  const dt_iop_order_iccprofile_info_t *profile = dt_ioppr_get_pipe_current_profile_info(target, &_s.ppipe);
  if(!profile)
  {
    *err = g_strdup("no working profile for color equalizer picker");
    return FALSE;
  }

  lib_colorpicker_stats pick;
  if(hue)
  {
    dt_color_picker_helper(w.dsc, w.data, &w.roi, box, TRUE, pick, w.dsc->cst, IOP_CS_JZCZHZ, profile);
    json_builder_set_member_name(b, "hue");
    // Both hue origins are sampled by darktable's JzCzhz picker. Use
    // the narrower range so an area crossing the hue seam stays narrow.
    if(pick[DT_PICK_MEAN][0] < 0.0001f || pick[DT_PICK_MEAN][1] < 0.0001f)
    {
      json_builder_add_null_value(b);
      return TRUE;
    }
    const gboolean shifted = pick[DT_PICK_MAX][2] - pick[DT_PICK_MIN][2]
                           > pick[DT_PICK_MAX][3] - pick[DT_PICK_MIN][3];
    const int channel = shifted ? 3 : 2;
    float positions[] = { pick[DT_PICK_MEAN][channel], pick[DT_PICK_MIN][channel], pick[DT_PICK_MAX][channel] };
    for(size_t i = 0; i < G_N_ELEMENTS(positions); i++)
    {
      const float position = positions[i] + (shifted ? 0.5f : 0.0f) - 20.0f / 360.0f;
      if(!isfinite(position))
      {
        json_builder_add_null_value(b);
        return TRUE;
      }
      // _get_hueval in colorequal.c removes the graph's 20-degree origin.
      positions[i] = position - floorf(position);
    }
    json_builder_begin_array(b);
    for(size_t i = 0; i < G_N_ELEMENTS(positions); i++) json_builder_add_double_value(b, positions[i]);
    json_builder_end_array(b);
    return TRUE;
  }

  // colorequal.c uses the per-channel RGB maxima in the current pipe profile.
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  dt_aligned_pixel_t xyz_d50 = { 0 }, xyz_d65 = { 0 }, ych = { 0 };
  dt_ioppr_rgb_matrix_to_xyz(pick[DT_PICK_MAX], xyz_d50, profile->matrix_in_transposed,
                             profile->lut_in, profile->unbounded_coeffs_in,
                             profile->lutsize, profile->nonlinearlut);
  XYZ_D50_to_D65(xyz_d50, xyz_d65);
  XYZ_to_Ych(xyz_d65, ych);
  const float value = log2f(ych[0]);
  if(!isfinite(value))
  {
    *err = g_strdup("white level picker could not calculate a luminance");
    return FALSE;
  }
  masks_add_num(b, "value", value);
  return TRUE;
}

gboolean masks_monochrome_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs an enabled monochrome module");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_LAB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("monochrome picker area is outside the module input");
    return FALSE;
  }

  // monochrome.c uses an area picker in Lab without denoising.
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, IOP_CS_LAB, IOP_CS_NONE, NULL);
  double a = pick[DT_PICK_MEAN][1];
  double chroma_b = pick[DT_PICK_MEAN][2];
  const float da = pick[DT_PICK_MAX][1] - pick[DT_PICK_MIN][1];
  const float db = pick[DT_PICK_MAX][2] - pick[DT_PICK_MIN][2];
  if(!isfinite(a) || !isfinite(chroma_b) || !isfinite(da) || !isfinite(db))
  {
    *err = g_strdup("monochrome picker could not measure the selected area");
    return FALSE;
  }
  double size = CLAMP((da + db) / 128.0, .5, 3.0);
  double old_a, old_b;
  if(!session_read_field(target, "a", FALSE, &old_a, err)
     || !session_read_field(target, "b", FALSE, &old_b, err))
    return FALSE;
  if(fabs(a - old_a) < .0001 && fabs(chroma_b - old_b) < .0001)
  {
    // The pinned picker keeps the previous filter when the center matches.
    a = old_a;
    chroma_b = old_b;
    if(!session_read_field(target, "size", FALSE, &size, err)) return FALSE;
  }
  masks_add_num(b, "a", a);
  masks_add_num(b, "b", chroma_b);
  masks_add_num(b, "size", size);
  return TRUE;
}

// --- Color harmonizer: RYB/UCS LUTs, hue picker, and auto-detect (matches colorharmonizer.c) ---
#define _CH_LUT_SIZE 720
static gboolean _ch_luts_ready = FALSE;
static float _ch_ucs_to_ryb[_CH_LUT_SIZE];
static float _ch_ryb_to_ucs[_CH_LUT_SIZE];

static float _ch_hue_dist(float a, float b)
{
  float d = fabsf(a - b);
  return d > 0.5f ? 1.0f - d : d;
}

static float _ch_hue_lerp(float a, float b, float t)
{
  float d = b - a;
  if(d > 0.5f) d -= 1.0f;
  else if(d < -0.5f) d += 1.0f;
  float r = a + d * t;
  r -= floorf(r);
  return r;
}

static float _ch_find_max_chroma(float ucs_hue)
{
  const float L_white = Y_to_dt_UCS_L_star(1.0f);
  const float H = ucs_hue * DT_2PI_F - M_PI_F;
  float lo = 0.0f, hi = 2.0f;
  for(int iter = 0; iter < 16; iter++)
  {
    const float mid = 0.5f * (lo + hi);
    const dt_aligned_pixel_t jch = { 0.65f, mid, H, 0.0f };
    dt_aligned_pixel_t srgb = { 0 };
    dt_UCS_JCH_to_sRGB(jch, L_white, srgb);
    if(srgb[0] >= 0.0f && srgb[0] <= 1.0f
       && srgb[1] >= 0.0f && srgb[1] <= 1.0f
       && srgb[2] >= 0.0f && srgb[2] <= 1.0f)
      lo = mid;
    else
      hi = mid;
  }
  return lo;
}

static void _ch_build_luts(void)
{
  if(_ch_luts_ready) return;
  const float L_white = Y_to_dt_UCS_L_star(1.0f);
  for(int i = 0; i < _CH_LUT_SIZE; i++)
  {
    const float ucs_hue = (float)i / (float)_CH_LUT_SIZE;
    const float H = ucs_hue * DT_2PI_F - M_PI_F;
    const float C = _ch_find_max_chroma(ucs_hue) * 0.85f;
    const dt_aligned_pixel_t jch = { 0.65f, C, H, 0.0f };
    dt_aligned_pixel_t srgb = { 0 }, lin = { 0 }, hcv = { 0 };
    dt_UCS_JCH_to_sRGB(jch, L_white, srgb);
    for(int c = 0; c < 3; c++) srgb[c] = CLAMP(srgb[c], 0.0f, 1.0f);
    dt_sRGB_to_linear_sRGB(srgb, lin);
    dt_RGB_2_HCV(lin, hcv);
    _ch_ucs_to_ryb[i] = dt_rgb_hue_to_ryb_hue(hcv[0]);
  }
  for(int j = 0; j < _CH_LUT_SIZE; j++)
  {
    const float target = (float)j / (float)_CH_LUT_SIZE;
    float best_d = 2.0f;
    int best_i = 0;
    for(int i = 0; i < _CH_LUT_SIZE; i++)
    {
      const float d = _ch_hue_dist(_ch_ucs_to_ryb[i], target);
      if(d < best_d) { best_d = d; best_i = i; }
    }
    _ch_ryb_to_ucs[j] = (float)best_i / (float)_CH_LUT_SIZE;
  }
  _ch_luts_ready = TRUE;
}

static float _ch_ucs_to_ryb_fast(float ucs_hue)
{
  _ch_build_luts();
  ucs_hue -= floorf(ucs_hue);
  const float f = ucs_hue * (float)_CH_LUT_SIZE;
  const int i0 = ((int)floorf(f)) % _CH_LUT_SIZE;
  const int i1 = (i0 + 1) % _CH_LUT_SIZE;
  return _ch_hue_lerp(_ch_ucs_to_ryb[i0], _ch_ucs_to_ryb[i1], f - floorf(f));
}

static float _ch_ryb_to_ucs_fast(float ryb_hue)
{
  _ch_build_luts();
  ryb_hue -= floorf(ryb_hue);
  const float f = ryb_hue * (float)_CH_LUT_SIZE;
  const int i0 = ((int)floorf(f)) % _CH_LUT_SIZE;
  const int i1 = (i0 + 1) % _CH_LUT_SIZE;
  return _ch_hue_lerp(_ch_ryb_to_ucs[i0], _ch_ryb_to_ucs[i1], f - floorf(f));
}

gboolean masks_colorharmonizer_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs an enabled color harmonizer module");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  const dt_iop_order_iccprofile_info_t *profile = dt_ioppr_get_pipe_current_profile_info(target, &_s.ppipe);
  if(!profile)
  {
    *err = g_strdup("color harmonizer picker could not read the working profile");
    return FALSE;
  }
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("color harmonizer picker area is outside the module input");
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, TRUE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  dt_aligned_pixel_t px_rgb = { fmaxf(pick[DT_PICK_MEAN][0], 0.0f),
                                fmaxf(pick[DT_PICK_MEAN][1], 0.0f),
                                fmaxf(pick[DT_PICK_MEAN][2], 0.0f), 0.0f };
  dt_aligned_pixel_t xyz_d50 = { 0 }, xyz_d65 = { 0 }, xyy = { 0 }, jch = { 0 };
  dt_ioppr_rgb_matrix_to_xyz(px_rgb, xyz_d50, profile->matrix_in_transposed,
                             profile->lut_in, profile->unbounded_coeffs_in,
                             profile->lutsize, profile->nonlinearlut);
  XYZ_D50_to_D65(xyz_d50, xyz_d65);
  dt_D65_XYZ_to_xyY(xyz_d65, xyy);
  const float L_white = Y_to_dt_UCS_L_star(1.0f);
  xyY_to_dt_UCS_JCH(xyy, L_white, jch);
  float hue = (jch[2] + M_PI_F) / DT_2PI_F;
  if(!isfinite(hue))
  {
    *err = g_strdup("color harmonizer picker could not calculate a hue");
    return FALSE;
  }
  hue -= floorf(hue);
  masks_add_num(b, "hue", hue);
  return TRUE;
}

gboolean masks_colorharmonizer_auto(dt_iop_module_t *target, JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("auto-detect needs an enabled color harmonizer module");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  const dt_iop_order_iccprofile_info_t *profile = dt_ioppr_get_pipe_current_profile_info(target, &_s.ppipe);
  if(!profile)
  {
    *err = g_strdup("color harmonizer picker could not read the working profile");
    return FALSE;
  }
  const float L_white = Y_to_dt_UCS_L_star(1.0f);
  float histo[360] = { 0 };
  const size_t npix = (size_t)w.roi.width * (size_t)w.roi.height;
  for(size_t k = 0; k < npix; k++)
  {
    const float *px = w.data + k * 4;
    dt_aligned_pixel_t rgb = { fmaxf(px[0], 0.0f), fmaxf(px[1], 0.0f), fmaxf(px[2], 0.0f), 0.0f };
    dt_aligned_pixel_t xyz_d50 = { 0 }, xyz_d65 = { 0 }, xyy = { 0 }, jch = { 0 };
    dt_ioppr_rgb_matrix_to_xyz(rgb, xyz_d50, profile->matrix_in_transposed,
                               profile->lut_in, profile->unbounded_coeffs_in,
                               profile->lutsize, profile->nonlinearlut);
    XYZ_D50_to_D65(xyz_d50, xyz_d65);
    dt_D65_XYZ_to_xyY(xyz_d65, xyy);
    xyY_to_dt_UCS_JCH(xyy, L_white, jch);
    if(isfinite(jch[1]) && isfinite(jch[2]) && jch[1] > 0.01f)
    {
      float h = (jch[2] + M_PI_F) / DT_2PI_F;
      h -= floorf(h);
      int bin = (int)floorf(h * 360.0f) % 360;
      if(bin < 0) bin += 360;
      histo[bin] += jch[1];
    }
  }
  for(int pass = 0; pass < 3; pass++)
  {
    float tmp[360];
    for(int i = 0; i < 360; i++)
      tmp[i] = (histo[(i + 359) % 360] + histo[i] + histo[(i + 1) % 360]) / 3.0f;
    memcpy(histo, tmp, sizeof(histo));
  }
  float total = 0.0f;
  for(int i = 0; i < 360; i++) total += histo[i];
  if(total <= 0.0f)
  {
    *err = g_strdup("color harmonizer auto-detect found no chromatic pixels");
    return FALSE;
  }
  _ch_build_luts();
  int best_rule = 3;
  float best_anchor = 0.1f;
  float best_score = -1.0f;
  for(int r = 0; r < 9; r++)
  {
    for(int a = 0; a < 360; a++)
    {
      const float anchor = (float)a / 360.0f;
      const int rotation = ((int)roundf(_ch_ucs_to_ryb_fast(anchor) * 360.0f)) % 360;
      float node_angles[4] = { 0 };
      int num_nodes = 0;
      dt_color_harmony_get_sector_angles((dt_color_harmony_type_t)(r + 1), rotation, node_angles, &num_nodes);
      if(num_nodes <= 0) continue;
      float nodes[4];
      for(int n = 0; n < num_nodes; n++) nodes[n] = _ch_ryb_to_ucs_fast(node_angles[n]);
      const float sigma = 0.5f / (float)num_nodes;
      const float inv_2s2 = 1.0f / (2.0f * sigma * sigma);
      float weighted = 0.0f;
      for(int bin = 0; bin < 360; bin++)
      {
        if(histo[bin] <= 0.0f) continue;
        const float bh = ((float)bin + 0.5f) / 360.0f;
        float max_w = 0.0f;
        for(int n = 0; n < num_nodes; n++)
        {
          const float d = _ch_hue_dist(bh, nodes[n]);
          const float wgt = expf(-d * d * inv_2s2);
          if(wgt > max_w) max_w = wgt;
        }
        weighted += histo[bin] * max_w;
      }
      const float score = weighted / total;
      if(score > best_score)
      {
        best_score = score;
        best_rule = r;
        best_anchor = anchor;
      }
    }
  }
  json_builder_set_member_name(b, "rule");
  json_builder_add_int_value(b, best_rule);
  masks_add_num(b, "anchor_hue", best_anchor);
  return TRUE;
}

// --- Graduated density, Split-toning, Colorize: HSL color pickers (match IOPs) ---
static gboolean _masks_rgb_hsl_pick(dt_iop_module_t *target, const char *label, const float area[4],
                                    JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup_printf("picker needs an enabled %s module", label);
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup_printf("%s picker area is outside the module input", label);
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  float H = 0.0f, S = 0.0f, L = 0.0f;
  rgb2hsl(pick[DT_PICK_MEAN], &H, &S, &L);
  if(!isfinite(H) || !isfinite(S))
  {
    *err = g_strdup_printf("%s picker could not measure the selected point", label);
    return FALSE;
  }
  masks_add_num(b, "hue", CLAMP(H, 0.0f, 1.0f));
  masks_add_num(b, "saturation", CLAMP(S, 0.0f, 1.0f));
  return TRUE;
}

gboolean masks_graduatednd_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  return _masks_rgb_hsl_pick(target, "graduated density", area, b, err);
}

gboolean masks_splittoning_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  return _masks_rgb_hsl_pick(target, "split-toning", area, b, err);
}

gboolean masks_colorize_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs an enabled colorize module");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_LAB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("colorize picker area is outside the module input");
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, IOP_CS_LAB, IOP_CS_NONE, NULL);
  dt_aligned_pixel_t XYZ = { 0.0f };
  dt_aligned_pixel_t rgb = { 0.0f };
  dt_Lab_to_XYZ(pick[DT_PICK_MEAN], XYZ);
  dt_XYZ_to_sRGB(XYZ, rgb);
  float H = 0.0f, S = 0.0f, L = 0.0f;
  rgb2hsl(rgb, &H, &S, &L);
  if(!isfinite(H) || !isfinite(S))
  {
    *err = g_strdup("colorize picker could not measure the selected point");
    return FALSE;
  }
  masks_add_num(b, "hue", CLAMP(H, 0.0f, 1.0f));
  masks_add_num(b, "saturation", CLAMP(S, 0.0f, 1.0f));
  return TRUE;
}

static void _masks_add_vec3(JsonBuilder *b, const char *name, const float v[3])
{
  json_builder_set_member_name(b, name);
  json_builder_begin_array(b);
  for(int k = 0; k < 3; k++) json_builder_add_double_value(b, v[k]);
  json_builder_end_array(b);
}

// borders.c / watermark.c: colors stored as sRGB [r, g, b] in 0..1,
// sampled from the module's sRGB input (after colorout).
static gboolean _srgb_input_pick(dt_iop_module_t *target, const float area[4], const char *label,
                                 JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup_printf("picker needs an enabled %s module", label);
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup_printf("%s picker area is outside the module input", label);
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  const float r = pick[DT_PICK_MEAN][0], g = pick[DT_PICK_MEAN][1], bl = pick[DT_PICK_MEAN][2];
  if(!isfinite(r) || !isfinite(g) || !isfinite(bl))
  {
    *err = g_strdup_printf("%s picker could not measure the selected point", label);
    return FALSE;
  }
  masks_add_num(b, "r", CLAMP(r, 0.0f, 1.0f));
  masks_add_num(b, "g", CLAMP(g, 0.0f, 1.0f));
  masks_add_num(b, "b", CLAMP(bl, 0.0f, 1.0f));
  return TRUE;
}

gboolean masks_borders_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  return _srgb_input_pick(target, area, "framing", b, err);
}

gboolean masks_watermark_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  return _srgb_input_pick(target, area, "watermark", b, err);
}

// tonecurve.c picker_scale(): L in 0..100 -> 0..1, a/b in -128..128 -> 0..1.
gboolean masks_tonecurve_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs an enabled tone curve module");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_LAB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("tone curve picker area is outside the module input");
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, IOP_CS_LAB, IOP_CS_NONE, NULL);
  const int stats[3] = { DT_PICK_MIN, DT_PICK_MEAN, DT_PICK_MAX };
  const char *names[3] = { "min", "mean", "max" };
  for(int s = 0; s < 3; s++)
  {
    const float *in = pick[stats[s]];
    if(!isfinite(in[0]) || !isfinite(in[1]) || !isfinite(in[2]))
    {
      *err = g_strdup("tone curve picker could not measure the selected area");
      return FALSE;
    }
    const float scaled[3] = {
      CLAMP(in[0] / 100.0f, 0.0f, 1.0f),
      CLAMP((in[1] + 128.0f) / 256.0f, 0.0f, 1.0f),
      CLAMP((in[2] + 128.0f) / 256.0f, 0.0f, 1.0f),
    };
    _masks_add_vec3(b, names[s], scaled);
  }
  return TRUE;
}

// rgbcurve.c picker_scale(): scales RGB (independent) or luminance (linked)
// and optionally compensates middle gray to match the curve graph axes.
static void _rgbcurve_picker_scale(const float *in, float out[3], const int autoscale,
                                  const gboolean compensate,
                                  const dt_iop_order_iccprofile_info_t *work_profile)
{
  if(autoscale == 1)
  {
    for(int c = 0; c < 3; c++)
      out[c] = (compensate && work_profile) ? dt_ioppr_compensate_middle_grey(in[c], work_profile) : in[c];
  }
  else
  {
    const float val = work_profile
      ? dt_ioppr_get_rgb_matrix_luminance(in, work_profile->matrix_in, work_profile->lut_in,
                                          work_profile->unbounded_coeffs_in, work_profile->lutsize,
                                          work_profile->nonlinearlut)
      : dt_camera_rgb_luminance(in);
    out[0] = (compensate && work_profile) ? dt_ioppr_compensate_middle_grey(val, work_profile) : val;
    out[1] = out[2] = 0.0f;
  }
  for(int c = 0; c < 3; c++) out[c] = CLAMP(out[c], 0.0f, 1.0f);
}

static gboolean _rgbcurve_sample(dt_iop_module_t *target, const float area[4],
                                 int *out_autoscale, float scaled[3][3], char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs an enabled RGB curve module");
    return FALSE;
  }
  double autoscale = 0.0, compensate = 0.0;
  if(!session_read_field(target, "curve_autoscale", FALSE, &autoscale, err)
     || !session_read_field(target, "compensate_middle_grey", FALSE, &compensate, err))
    return FALSE;
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("RGB curve picker area is outside the module input");
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  const dt_iop_order_iccprofile_info_t *work_profile = dt_ioppr_get_pipe_work_profile_info(&_s.ppipe);
  const int stats[3] = { DT_PICK_MIN, DT_PICK_MEAN, DT_PICK_MAX };
  for(int s = 0; s < 3; s++)
  {
    const float *in = pick[stats[s]];
    if(!isfinite(in[0]) || !isfinite(in[1]) || !isfinite(in[2]))
    {
      *err = g_strdup("RGB curve picker could not measure the selected area");
      return FALSE;
    }
    _rgbcurve_picker_scale(in, scaled[s], (int)autoscale, compensate != 0.0, work_profile);
  }
  *out_autoscale = (int)autoscale;
  return TRUE;
}

gboolean masks_rgbcurve_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  int autoscale = 0;
  float scaled[3][3];
  if(!_rgbcurve_sample(target, area, &autoscale, scaled, err)) return FALSE;
  const char *names[3] = { "min", "mean", "max" };
  for(int s = 0; s < 3; s++) _masks_add_vec3(b, names[s], scaled[s]);
  return TRUE;
}

static void _rgbcurve_insert_node(float xs[20], float ys[20], int *count, const float x, const float y)
{
  int sel = *count;
  for(int k = 0; k < *count; k++)
  {
    if(xs[k] > x) { sel = k; break; }
  }
  for(int i = *count; i > sel; i--)
  {
    xs[i] = xs[i - 1];
    ys[i] = ys[i - 1];
  }
  xs[sel] = x;
  ys[sel] = y;
  (*count)++;
}

// rgbcurve.c color_picker_apply(): builds curve nodes on `channel` from the
// sampled area (mode: 0 = flat, 1 = positive, -1 = negative).
gboolean masks_rgbcurve_set_values(dt_iop_module_t *target, const float area[4], int channel, int mode,
                                   JsonBuilder *b, char **err)
{
  if(channel < 0 || channel > 2 || mode < -1 || mode > 1)
  {
    *err = g_strdup("invalid RGB curve picker channel or mode");
    return FALSE;
  }
  int autoscale = 0;
  float scaled[3][3];
  if(!_rgbcurve_sample(target, area, &autoscale, scaled, err)) return FALSE;
  const int ch = autoscale == 1 ? channel : 0;

  float xs[20] = { 0.0f, 1.0f };
  float ys[20] = { 0.0f, 1.0f };
  int count = 2;
  const float inc = 0.05f * (float)mode;
  _rgbcurve_insert_node(xs, ys, &count, scaled[0][ch], scaled[0][ch]);
  _rgbcurve_insert_node(xs, ys, &count, CLAMP(scaled[1][ch] - inc, 0.0f, 1.0f),
                        CLAMP(scaled[1][ch] + inc, 0.0f, 1.0f));
  _rgbcurve_insert_node(xs, ys, &count, scaled[2][ch], scaled[2][ch]);
  if(count == 5)
  {
    _rgbcurve_insert_node(xs, ys, &count,
                          CLAMP(xs[1] - inc + (xs[3] - xs[1]) * 0.5f, 0.0f, 1.0f),
                          CLAMP(ys[1] + inc + (ys[3] - ys[1]) * 0.5f, 0.0f, 1.0f));
  }

  // Keep (0, 0) and (1, 1) endpoints and strictly increasing x (matching
  // DT_IOP_RGBCURVE_MIN_X_DISTANCE) so flat/saturated picks cannot stall spline fit.
  const float min_dist = 0.0025f;
  float out_x[20] = { 0.0f };
  float out_y[20] = { 0.0f };
  int out_count = 1;
  for(int k = 1; k < count - 1; k++)
  {
    if(xs[k] - out_x[out_count - 1] > min_dist && 1.0f - xs[k] > min_dist)
    {
      out_x[out_count] = xs[k];
      out_y[out_count] = ys[k];
      out_count++;
    }
  }
  out_x[out_count] = 1.0f;
  out_y[out_count] = 1.0f;
  out_count++;

  char key[48];
  g_snprintf(key, sizeof(key), "curve_num_nodes[%d]", ch);
  json_builder_set_member_name(b, key);
  json_builder_add_int_value(b, out_count);
  g_snprintf(key, sizeof(key), "curve_type[%d]", ch);
  json_builder_set_member_name(b, key);
  json_builder_add_int_value(b, 2); // MONOTONE_HERMITE
  for(int k = 0; k < out_count; k++)
  {
    g_snprintf(key, sizeof(key), "curve_nodes[%d][%d].x", ch, k);
    masks_add_num(b, key, out_x[k]);
    g_snprintf(key, sizeof(key), "curve_nodes[%d][%d].y", ch, k);
    masks_add_num(b, key, out_y[k]);
  }
  return TRUE;
}

// colorzones.c: sample Lab input into LCh [L/100, C/(128*sqrt(2)), h] in 0..1.
gboolean masks_colorzones_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs an enabled color zones module");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_LAB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("color zones picker area is outside the module input");
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, IOP_CS_LAB, IOP_CS_LCH, NULL);
  const float norm_c = 128.0f * (float)M_SQRT2;
  const int stats[3] = { DT_PICK_MIN, DT_PICK_MEAN, DT_PICK_MAX };
  const char *names[3] = { "min", "mean", "max" };
  for(int s = 0; s < 3; s++)
  {
    const float *in = pick[stats[s]];
    if(!isfinite(in[0]) || !isfinite(in[1]) || !isfinite(in[2]))
    {
      *err = g_strdup("color zones picker could not measure the selected area");
      return FALSE;
    }
    const float scaled[3] = {
      CLAMP(in[0] / 100.0f, 0.0f, 1.0f),
      CLAMP(in[1] / norm_c, 0.0f, 1.0f),
      CLAMP(in[2], 0.0f, 1.0f),
    };
    _masks_add_vec3(b, names[s], scaled);
  }
  return TRUE;
}

// colorchecker.c and colorbalance.c color_picker_apply(): both modules take
// Lab input, so the picker's minimum, mean and maximum are the Lab values at
// the module input (self->picked_color_min, picked_color, picked_color_max).
// Neither module scales them here: the patch choice and the CDL fits are the
// caller's, from these values.
static gboolean _lab_range_pick(dt_iop_module_t *target, const float area[4], const char *label,
                                JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup_printf("picker needs an enabled %s module", label);
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_LAB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup_printf("%s picker area is outside the module input", label);
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, IOP_CS_LAB, IOP_CS_LAB, NULL);
  const int stats[3] = { DT_PICK_MIN, DT_PICK_MEAN, DT_PICK_MAX };
  const char *names[3] = { "min", "mean", "max" };
  for(int s = 0; s < 3; s++)
  {
    const float *in = pick[stats[s]];
    if(!isfinite(in[0]) || !isfinite(in[1]) || !isfinite(in[2]))
    {
      *err = g_strdup_printf("%s picker could not measure the selected area", label);
      return FALSE;
    }
    _masks_add_vec3(b, names[s], in);
  }
  return TRUE;
}

gboolean masks_colorchecker_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  return _lab_range_pick(target, area, "color look up table", b, err);
}

gboolean masks_colorbalance_lgg_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  return _lab_range_pick(target, area, "color balance", b, err);
}

// satcurvergb.c color_picker_apply(): compute normalized perceptual saturation
// using the module's current formula (JzAzBz or dt UCS) and work profile.
gboolean masks_satcurvergb_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs an enabled saturation curve module");
    return FALSE;
  }
  gboolean (*pick_sat)(const dt_iop_module_t *, const dt_dev_pixelpipe_iop_t *,
                       const dt_iop_order_iccprofile_info_t *,
                       const float[4], const float[4], const float[4], float[3]) = NULL;
  if(!target->so->module
     || !g_module_symbol(target->so->module, "immage_satcurvergb_pick", (gpointer *)&pick_sat)
     || !pick_sat)
  {
    *err = g_strdup("saturation curve picker is unavailable");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("saturation curve picker area is outside the module input");
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  for(int s = 0; s < 3; s++)
  {
    const int idx = s == 0 ? DT_PICK_MEAN : s == 1 ? DT_PICK_MIN : DT_PICK_MAX;
    if(!isfinite(pick[idx][0]) || !isfinite(pick[idx][1]) || !isfinite(pick[idx][2]))
    {
      *err = g_strdup("saturation curve picker could not measure the selected area");
      return FALSE;
    }
  }
  const dt_iop_order_iccprofile_info_t *work_profile = dt_ioppr_get_pipe_current_profile_info(target, &_s.ppipe);
  if(!work_profile) work_profile = dt_ioppr_get_pipe_work_profile_info(&_s.ppipe);
  dt_dev_pixelpipe_iop_t *piece = session_piece(&_s.ppipe, target);
  float s_norm[3] = { 0.0f, 0.0f, 0.0f };
  if(!pick_sat(target, piece, work_profile, pick[DT_PICK_MEAN], pick[DT_PICK_MIN], pick[DT_PICK_MAX], s_norm))
  {
    *err = g_strdup("saturation curve picker could not evaluate saturation");
    return FALSE;
  }
  const float mean = CLAMP(s_norm[0], 0.0f, 1.0f);
  const float s1 = CLAMP(s_norm[1], 0.0f, 1.0f);
  const float s2 = CLAMP(s_norm[2], 0.0f, 1.0f);
  masks_add_num(b, "mean", mean);
  masks_add_num(b, "min", fminf(s1, s2));
  masks_add_num(b, "max", fmaxf(s1, s2));
  return TRUE;
}

gboolean masks_satcurvergb_histogram(dt_iop_module_t *target, JsonBuilder *b, char **err)
{
  gboolean (*read_bins)(const dt_iop_module_t *, const dt_dev_pixelpipe_iop_t *,
                        const dt_iop_order_iccprofile_info_t *,
                        const float *, const dt_iop_roi_t *, int *, size_t) = NULL;
  if(!target->so->module
     || !g_module_symbol(target->so->module, "immage_satcurvergb_histogram", (gpointer *)&read_bins)
     || !read_bins)
  {
    *err = g_strdup("saturation curve histogram is unavailable");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  const dt_iop_order_iccprofile_info_t *work_profile = dt_ioppr_get_pipe_current_profile_info(target, &_s.ppipe);
  if(!work_profile) work_profile = dt_ioppr_get_pipe_work_profile_info(&_s.ppipe);
  dt_dev_pixelpipe_iop_t *piece = session_piece(&_s.ppipe, target);
  int bins[256];
  if(!read_bins(target, piece, work_profile, w.data, &w.roi, bins, G_N_ELEMENTS(bins)))
  {
    *err = g_strdup("saturation curve could not calculate the histogram");
    return FALSE;
  }
  json_builder_set_member_name(b, "bins");
  json_builder_begin_array(b);
  for(size_t i = 0; i < G_N_ELEMENTS(bins); i++) json_builder_add_int_value(b, bins[i]);
  json_builder_end_array(b);
  return TRUE;
}

gboolean masks_graduatednd_points(dt_iop_module_t *target, const gboolean to_grad,
                                  float a, float b_val, float c, float d, JsonBuilder *b, char **err)
{
  session_pipe_ready();
  dt_dev_pixelpipe_t *pipe = &_s.pipe;
  if(!pipe || pipe->processed_width <= 0 || pipe->processed_height <= 0)
  {
    *err = g_strdup("pipe is not ready for graduated density geometry");
    return FALSE;
  }
  dt_dev_pixelpipe_iop_t *piece = NULL;
  for(GList *n = pipe->nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *p = n->data;
    if(p && p->module == target) { piece = p; break; }
  }
  const float wp = piece && piece->buf_out.width > 0 ? (float)piece->buf_out.width : (float)pipe->processed_width;
  const float hp = piece && piece->buf_out.height > 0 ? (float)piece->buf_out.height : (float)pipe->processed_height;
  const float wd = (float)pipe->processed_width;
  const float ht = (float)pipe->processed_height;

  if(to_grad)
  {
    // (a, b_val) = (xa, ya), (c, d) = (xb, yb) in normalized shown-image [0..1]
    float pts[4] = { a * wd, b_val * ht, c * wd, d * ht };
    if(piece)
      session_distort(pipe, TRUE, target->iop_order, DT_DEV_TRANSFORM_DIR_FORW_EXCL, pts, 2);
    const float ua = pts[0] / wp, va = pts[1] / hp;
    const float ub = pts[2] / wp, vb = pts[3] / hp;
    const float v = atan2f(vb - va, ub - ua);
    float rotation = rad2degf(-v);
    if(rotation > 180.0f) rotation -= 360.0f;
    if(rotation < -180.0f) rotation += 360.0f;
    const float offset = 50.0f * (-2.0f * sinf(v) * ua + sinf(v) - cosf(v) + 1.0f + 2.0f * cosf(v) * va);
    masks_add_num(b, "rotation", rotation);
    masks_add_num(b, "offset", offset);
    return TRUE;
  }

  // from_grad: a = rotation (deg), b_val = offset
  const float rotation = a;
  const float offset = b_val;
  const float v = deg2radf(-rotation);
  const float sinv = sinf(v);
  const float cosv = cosf(v);
  float xx1 = 0.0f, yy1 = 0.0f, xx2 = 0.0f, yy2 = 0.0f;
  if(fabsf(sinv) < 1e-5f)
  {
    if(cosv > 0.0f)
    {
      yy1 = yy2 = hp * offset / 100.0f;
      xx1 = 0.1f * wp; xx2 = 0.9f * wp;
    }
    else
    {
      yy1 = yy2 = hp * (1.0f - offset / 100.0f);
      xx1 = 0.9f * wp; xx2 = 0.1f * wp;
    }
  }
  else if(fabsf(cosv) < 1e-5f)
  {
    if(sinv < 0.0f)
    {
      xx1 = xx2 = wp * offset / 100.0f;
      yy1 = 0.9f * hp; yy2 = 0.1f * hp;
    }
    else
    {
      xx1 = xx2 = wp * (1.0f - offset / 100.0f);
      yy1 = 0.1f * hp; yy2 = 0.9f * hp;
    }
  }
  else
  {
    // Intersect line with y = 0 and y = hp, then clip to [0, wp] x [0, hp]
    xx1 = (sinv - cosv + 1.0f - offset / 50.0f) * wp * 0.5f / sinv;
    yy1 = 0.0f;
    xx2 = (sinv + cosv + 1.0f - offset / 50.0f) * wp * 0.5f / sinv;
    yy2 = hp;
    // Clip to x in [0, wp]
    if(xx1 < 0.0f || xx1 > wp)
    {
      const float cx = xx1 < 0.0f ? 0.0f : wp;
      const float t = (cx - xx1) / (xx2 - xx1);
      if(isfinite(t)) { xx1 = cx; yy1 = yy1 + t * (yy2 - yy1); }
    }
    if(xx2 < 0.0f || xx2 > wp)
    {
      const float cx = xx2 < 0.0f ? 0.0f : wp;
      const float t = (cx - xx1) / (xx2 - xx1);
      if(isfinite(t)) { xx2 = cx; yy2 = yy1 + t * (yy2 - yy1); }
    }
    const float dx = xx2 - xx1, dy = yy2 - yy1;
    xx1 += dx * 0.1f; yy1 += dy * 0.1f;
    xx2 -= dx * 0.1f; yy2 -= dy * 0.1f;
    const gboolean want_ltr = (rotation > -90.0f && rotation < 90.0f);
    if((want_ltr && xx1 > xx2) || (!want_ltr && xx1 < xx2))
    {
      float tx = xx1, ty = yy1;
      xx1 = xx2; yy1 = yy2;
      xx2 = tx; yy2 = ty;
    }
  }
  float pts[4] = { xx1, yy1, xx2, yy2 };
  if(piece)
    session_distort(pipe, FALSE, target->iop_order, DT_DEV_TRANSFORM_DIR_FORW_EXCL, pts, 2);
  masks_add_num(b, "xa", pts[0] / wd);
  masks_add_num(b, "ya", pts[1] / ht);
  masks_add_num(b, "xb", pts[2] / wd);
  masks_add_num(b, "yb", pts[3] / ht);
  return TRUE;
}

gboolean masks_channelmixerrgb_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err)
{
  if(!target->enabled)
  {
    *err = g_strdup("picker needs an enabled color calibration module");
    return FALSE;
  }
  double adapt = 0.0;
  if(!session_read_field(target, "adaptation", FALSE, &adapt, err)) return FALSE;
  if((int)adapt == 4)
  {
    *err = g_strdup("CAT picker requires an active chromatic adaptation method");
    return FALSE;
  }
  _working_t w;
  if(!_working_at_module(&w, _STAGE_RGB_INPUT, target, err)) return FALSE;
  const dt_iop_order_iccprofile_info_t *profile = dt_ioppr_get_pipe_work_profile_info(&_s.ppipe);
  if(!profile)
  {
    *err = g_strdup("color calibration picker could not read the working profile");
    return FALSE;
  }
  int box[4];
  if(!_picker_box(&w, target, area, box))
  {
    *err = g_strdup("color calibration picker area is outside the module input");
    return FALSE;
  }
  lib_colorpicker_stats pick;
  dt_color_picker_helper(w.dsc, w.data, &w.roi, box, FALSE, pick, w.dsc->cst, IOP_CS_NONE, NULL);
  dt_aligned_pixel_t XYZ = { 0.f };
  dot_product(pick[DT_PICK_MEAN], profile->matrix_in, XYZ);
  double x = 0.0, y = 0.0, temp = 0.0;
  if(!wb_channelmixerrgb_pick_xyz(target, XYZ, &x, &y, &temp, err)) return FALSE;
  json_builder_set_member_name(b, "illuminant");
  json_builder_add_int_value(b, 7);
  masks_add_num(b, "x", x);
  masks_add_num(b, "y", y);
  masks_add_num(b, "temperature", temp);
  return TRUE;
}

// Lightroom's Upright: rotate and perspective's rotation and lens shifts
// that make the photo's lines level and plumb (upright.c). mode is
// "level", "vertical", "full", "auto" or "guided"; guided fits `guides`,
// the lines drawn (x1, y1, x2, y2 in the input image, 0-1), in place of
// the lines found. the fit starts from neutral, as it only reads the
// image ahead of rotate and perspective; `aspect` is held fixed
gboolean masks_upright(const char *mode, JsonArray *guides, const double aspect, JsonBuilder *b,
                       char **err)
{
  dt_iop_module_t *ashift = session_module("ashift", err);
  if(!ashift) return FALSE;
  _working_t w;
  if(!_working_at(&w, _STAGE_ASHIFT, err)) return FALSE;
  dt_dev_pixelpipe_iop_t *piece = session_piece(&_s.ppipe, ashift);
  if(!piece)
  {
    *err = g_strdup("rotate and perspective is not in the pipe");
    return FALSE;
  }
  const int width = piece->buf_in.width, height = piece->buf_in.height;

  // whether the frame turns by 90 degrees after rotate and perspective,
  // which swaps its fit's axes; worked out as ashift.c's process() does
  float corners[4] = { 0.0f, 0.0f, width, height };
  const float ivec[2] = { corners[2] - corners[0], corners[3] - corners[1] };
  dt_dev_distort_backtransform_plus(&_s.dev, &_s.ppipe, ashift->iop_order,
                                    DT_DEV_TRANSFORM_DIR_FORW_EXCL, corners, 2);
  const float ovec[2] = { corners[2] - corners[0], corners[3] - corners[1] };
  const float alpha = acosf(CLAMP((ivec[0] * ovec[0] + ivec[1] * ovec[1])
                                  / (hypotf(ivec[0], ivec[1]) * hypotf(ovec[0], ovec[1])), -1.0f, 1.0f));
  const gboolean flipped = fabsf(fmodf(alpha + M_PI_F, M_PI_F) - M_PI_2f) < M_PI_4f;

  const gboolean guided = !g_strcmp0(mode, "guided");
  upright_lines_t *lines = NULL;
  if(guided)
  {
    const guint n = guides ? json_array_get_length(guides) / 4 : 0;
    if(n)
    {
      float *pts = g_new(float, 4 * n);
      for(guint k = 0; k < 2 * n; k++)
      {
        pts[2 * k] = json_array_get_double_element(guides, 2 * k) * _s.ppipe.iwidth;
        pts[2 * k + 1] = json_array_get_double_element(guides, 2 * k + 1) * _s.ppipe.iheight;
      }
      // into rotate and perspective's input, through the modules ahead of it
      dt_dev_distort_transform_plus(&_s.dev, &_s.ppipe, ashift->iop_order,
                                    DT_DEV_TRANSFORM_DIR_BACK_EXCL, pts, 2 * n);
      lines = upright_drawn(pts, n);
      g_free(pts);
    }
  }
  else
  {
    // line detection works on the image in place
    const size_t size = (size_t)4 * w.roi.width * w.roi.height;
    float *buf = dt_alloc_align_float(size);
    if(buf)
    {
      memcpy(buf, w.data, size * sizeof(float));
      lines = upright_detect(buf, w.roi.width, w.roi.height, w.roi.x, w.roi.y, w.roi.scale,
                             dt_image_is_raw(&_s.dev.image_storage));
      dt_free_align(buf);
    }
  }
  int vertical = 0, horizontal = 0;
  float vweight = 0.0f, hweight = 0.0f;
  upright_lines_counts(lines, &vertical, &horizontal, &vweight, &hweight);

  // the fits to try, in turn. Auto corrects both axes only when the
  // horizontal lines carry weight against the vertical ones, else it
  // keeps to Vertical, and to Level when even that fails. Guided corrects
  // the axes it has two lines for
  upright_fit_t tries[3];
  int count = 0;
  if(!g_strcmp0(mode, "level")) tries[count++] = UPRIGHT_LEVEL;
  else if(!g_strcmp0(mode, "vertical")) tries[count++] = UPRIGHT_VERTICAL;
  else if(!g_strcmp0(mode, "full")) tries[count++] = UPRIGHT_FULL;
  else if(guided)
    tries[count++] = vertical >= 2 && horizontal >= 2 ? UPRIGHT_FULL
                   : vertical >= 2 ? UPRIGHT_VERTICAL
                   : horizontal >= 2 ? UPRIGHT_HORIZONTAL : UPRIGHT_LEVEL;
  else
  {
    if(hweight >= 0.25f * vweight) tries[count++] = UPRIGHT_FULL;
    tries[count++] = UPRIGHT_VERTICAL;
    tries[count++] = UPRIGHT_LEVEL;
  }

  float rotation = 0.0f, shift_v = 0.0f, shift_h = 0.0f, shear = 0.0f;
  upright_result_t res = UPRIGHT_NOT_ENOUGH_LINES;
  upright_fit_t used = tries[0];
  for(int k = 0; k < count && res != UPRIGHT_OK; k++)
  {
    used = tries[k];
    res = upright_fit(lines, used, width, height, flipped, aspect, &rotation, &shift_v, &shift_h, &shear);
  }
  upright_lines_free(lines);
  if(res != UPRIGHT_OK)
  {
    *err = g_strdup(res == UPRIGHT_NOT_ENOUGH_LINES
                    ? (guided ? "draw at least two guides" : "not enough straight lines found in the photo")
                    : "the correction failed: try another mode, or correct by hand");
    return FALSE;
  }
  masks_add_num(b, "rotation", rotation);
  masks_add_num(b, "lensshift_v", shift_v);
  masks_add_num(b, "lensshift_h", shift_h);
  masks_add_num(b, "shear", shear);
  json_builder_set_member_name(b, "fit");
  json_builder_add_string_value(b, used == UPRIGHT_LEVEL ? "level"
                                   : used == UPRIGHT_VERTICAL ? "vertical"
                                   : used == UPRIGHT_HORIZONTAL ? "horizontal" : "full");
  return TRUE;
}

// a point (0-1) of the picture as its file shows it, turned by the EXIF
// orientation and nothing else of the edit (what a face scan measures,
// faces_service.rs), as a point of the shown image: the turn is undone as
// flip.c's distort_backtransform does, a raw's sensor margins (rawprepare's
// crop, which the scanned picture never had) are added back, and the point
// goes from the input through every module, as Guided's lines do
// (`_to_shown`), so flip's own turn, the crop, straighten and lens
// corrections all move it
static void _oriented_to_shown(const float x, const float y, float *ox, float *oy)
{
  const dt_image_t *img = &_s.dev.image_storage;
  const dt_image_orientation_t o = dt_image_orientation(img);
  float fx = x, fy = y;
  if(o & ORIENTATION_SWAP_XY)
  {
    fx = y;
    fy = x;
  }
  if(o & ORIENTATION_FLIP_X) fx = 1.0f - fx;
  if(o & ORIENTATION_FLIP_Y) fy = 1.0f - fy;
  if(dt_image_is_raw(img) && img->p_width > 0 && img->p_height > 0 && img->width > 0 && img->height > 0)
  {
    fx = (img->crop_x + fx * img->p_width) / (float)img->width;
    fy = (img->crop_y + fy * img->p_height) / (float)img->height;
  }
  _to_shown(fx, fy, ox, oy);
}

// points (x, y pairs, 0-1) of the shown image as points of the input
// image, before any distortion, or the reverse: where Guided's lines,
// kept in the input, show. `oriented`: the points are of the picture as its
// file shows it (`_oriented_to_shown`), and go to the shown image
void masks_points(JsonArray *pts, const gboolean to_shown, const gboolean oriented, JsonBuilder *b)
{
  json_builder_set_member_name(b, "points");
  json_builder_begin_array(b);
  const guint n = pts ? json_array_get_length(pts) / 2 : 0;
  for(guint k = 0; k < n; k++)
  {
    const float x = json_array_get_double_element(pts, 2 * k);
    const float y = json_array_get_double_element(pts, 2 * k + 1);
    float ox, oy;
    if(oriented) _oriented_to_shown(x, y, &ox, &oy);
    else if(to_shown) _to_shown(x, y, &ox, &oy);
    else _to_input(x, y, &ox, &oy);
    json_builder_add_double_value(b, ox);
    json_builder_add_double_value(b, oy);
  }
  json_builder_end_array(b);
}

// the photo's key: the mean log2 luminance at the tone mapper's input, over
// the same box, as auto exposure takes it; middle gray reads -2.47
gboolean masks_tone_key(JsonBuilder *b, char **err)
{
  _working_t w;
  if(!_working_at(&w, _STAGE_TONEMAPPER, err)) return FALSE;
  const dt_iop_order_iccprofile_info_t *pr = &w.profile;
  const int i0 = 0.02f * w.roi.width, j0 = 0.02f * w.roi.height;
  const int i1 = 0.98f * w.roi.width, j1 = 0.98f * w.roi.height;
  double sum = 0.0;
  size_t n = 0;
  for(int j = j0; j < j1; j++)
    for(int i = i0; i < i1; i++)
    {
      const float *px = w.data + 4 * ((size_t)j * w.roi.width + i);
      const dt_aligned_pixel_t rgb = { px[0], px[1], px[2], 0.0f };
      const float Y = dt_ioppr_get_rgb_matrix_luminance(rgb, pr->matrix_in, pr->lut_in, pr->unbounded_coeffs_in,
                                                        pr->lutsize, pr->nonlinearlut);
      sum += log2f(fmaxf(Y, 1e-6f));
      n++;
    }
  if(!n)
  {
    *err = g_strdup("the image is empty");
    return FALSE;
  }
  masks_add_num(b, "ev", sum / n);
  return TRUE;
}

// the top of an open-ended luminance range: a power of two, so the scaled
// limits land on exactly 1
#define _OPEN_TOP_EV 20.0f

// one channel's four limits, scaled into the parameters by the channel's
// boost so values above 1 fit
static void _set_channel(dt_develop_blend_params_t *bp, const int ch, const float lim[4], const gboolean invert)
{
  const float top = fmaxf(fmaxf(lim[2], lim[3]), 1e-6f);
  const float boost = top > 1.0f ? ceilf(log2f(top)) : 0.0f;
  bp->blendif_boost_factors[ch] = boost;
  for(int k = 0; k < 4; k++) bp->blendif_parameters[4 * ch + k] = lim[k] / exp2f(boost);
  bp->blendif |= 1u << ch;
  if(invert) bp->blendif |= 1u << (ch + 16);
  else bp->blendif &= ~(1u << (ch + 16));
}

// range components `list` as darktable's parametric channels in
// scene-referred RGB, set in `bp`; the channels multiply
static void _ranges_into(dt_develop_blend_params_t *bp, JsonArray *list)
{
  const guint n = list ? json_array_get_length(list) : 0;
  bp->blendif = 0;
  bp->blend_cst = DEVELOP_BLEND_CS_RGB_SCENE;
  for(guint k = 0; k < n; k++)
  {
    JsonObject *r = json_array_get_object_element(list, k);
    const char *type = json_object_get_string_member_with_default(r, "type", "");
    if(!g_strcmp0(type, "luminance"))
    {
      // a null end is open, which darktable takes from limits at 0 and at
      // the top of the boosted scale
      const gboolean open_lo = json_object_has_member(r, "lo") && json_object_get_null_member(r, "lo");
      const gboolean open_hi = json_object_has_member(r, "hi") && json_object_get_null_member(r, "hi");
      const float lo = open_lo ? 0.0f : json_object_get_double_member_with_default(r, "lo", -2.0);
      const float hi = open_hi ? 0.0f : json_object_get_double_member_with_default(r, "hi", 2.0);
      const float f = fmaxf(0.05f, json_object_get_double_member_with_default(r, "feather", 1.0));
      // the limits in EV, as luminance
      float lim[4] = { exp2f(lo - f), exp2f(lo), exp2f(hi), exp2f(hi + f) };
      if(open_lo) lim[0] = lim[1] = 0.0f;
      if(open_hi) lim[2] = lim[3] = exp2f(_OPEN_TOP_EV);
      _set_channel(bp, DEVELOP_BLENDIF_GRAY_in, lim, FALSE);
    }
    else if(!g_strcmp0(type, "color"))
    {
      const float h = json_object_get_double_member_with_default(r, "hue", 0.0);
      const float w = CLAMP(json_object_get_double_member_with_default(r, "width", 0.05), 0.005, 0.45);
      const float f = fminf(0.5f - w, CLAMP(json_object_get_double_member_with_default(r, "feather", 0.05), 0.002, 0.25));
      float lim[4] = { h - w - f, h - w, h + w, h + w + f };
      // a band across 0/1 cannot be one window; its complement can, inverted
      if(lim[0] < 0.0f || lim[3] > 1.0f)
      {
        const float c = h < 0.5f ? h + 0.5f : h - 0.5f;
        const float cw = 0.5f - w - f;
        const float inv[4] = { c - cw - f, c - cw, c + cw, c + cw + f };
        _set_channel(bp, DEVELOP_BLENDIF_hz_in, inv, TRUE);
      }
      else
        _set_channel(bp, DEVELOP_BLENDIF_hz_in, lim, FALSE);
      // near-neutral pixels have no hue to speak of; they stay out
      const float cmin = fmaxf(0.0f, json_object_get_double_member_with_default(r, "chroma", 0.002));
      const float chroma[4] = { cmin * 0.5f, cmin, 1e3f, 1e3f };
      _set_channel(bp, DEVELOP_BLENDIF_Cz_in, chroma, FALSE);
    }
    else if(!g_strcmp0(type, "parametric"))
    {
      // darktable's own numbers, per channel: the four markers in the
      // boosted 0-1 scale, polarity and boost
      JsonObject *chans = json_object_has_member(r, "channels") ? json_object_get_object_member(r, "channels") : NULL;
      for(int c = 0; chans && c < _N_CHANS; c++)
      {
        if(!json_object_has_member(chans, _chans[c].name)) continue;
        JsonObject *o = json_object_get_object_member(chans, _chans[c].name);
        JsonArray *pa = o && json_object_has_member(o, "p") ? json_object_get_array_member(o, "p") : NULL;
        if(!pa || json_array_get_length(pa) != 4) continue;
        const int ch = _chans[c].ch;
        float p[4];
        for(int i = 0; i < 4; i++)
        {
          p[i] = CLAMP(json_array_get_double_element(pa, i), 0.0, 1.0);
          if(i) p[i] = fmaxf(p[i], p[i - 1]);
          bp->blendif_parameters[4 * ch + i] = p[i];
        }
        bp->blendif_boost_factors[ch] = json_object_get_double_member_with_default(
          o, "boost", ch == DEVELOP_BLENDIF_Jz_in || ch == DEVELOP_BLENDIF_Cz_in ? -6.64385619 : 0.0);
        // a channel spanning everything selects all, whatever its polarity,
        // as darktable's own sliders leave it (blend_gui.c:873)
        if(p[1] <= 0.0f && p[2] >= 1.0f) continue;
        bp->blendif |= 1u << ch;
        if(json_object_get_boolean_member_with_default(o, "invert", FALSE)) bp->blendif |= 1u << (ch + 16);
      }
    }
  }
}

// instance `m` takes mask `root` (a mask's group or a combined mask's):
// its ranges group (_set_ranges_group) when it blends in scene-referred
// RGB, where ranges are measured, else its shapes alone. a module blending
// in another space (denoise in camera RGB, defringe in Lab) keeps it:
// forcing it into RGB blacked its output out. `invert` flips the whole
// mask, as darktable's conversion leaves a group more than one module
// renders (migrate_legacy.c, _polarity_movable)
static void _apply_ranges(dt_iop_module_t *m, dt_masks_form_t *root, const gboolean invert)
{
  dt_develop_blend_params_t *bp = m->blend_params;
  const dt_develop_blend_colorspace_t cst = dt_develop_blend_default_module_blend_colorspace(m);
  dt_masks_form_t *ranges = cst == DEVELOP_BLEND_CS_RGB_SCENE ? _ranges_group(root) : NULL;
  bp->blend_cst = cst;
  // the module's own parametric mask would multiply into the group's again
  // (blend.c), as darktable's conversion clears it (_clear_toplevel_blendif)
  bp->blendif = 0;
  memset(bp->blendif_parameters, 0, sizeof(bp->blendif_parameters));
  memset(bp->blendif_boost_factors, 0, sizeof(bp->blendif_boost_factors));
  bp->mask_mode = DEVELOP_MASK_ENABLED | DEVELOP_MASK_FLEXI;
  bp->mask_id = (ranges ? ranges : root)->formid;
  bp->mask_combine &= ~(DEVELOP_COMBINE_INV | DEVELOP_COMBINE_MASKS_POS | DEVELOP_COMBINE_INCL);
  // an older edit's ranges group lists its channels flat, and inverting
  // each would not invert their product: it inverts whole until reshaped
  if(ranges && _channels_group(root))
  {
    // the shapes as the panel shows them, inside the inverted ranges:
    // (1 - S) * (1 - r). inverting the whole S * r instead would turn a
    // subtracted shape into everything outside it. each member of the
    // ranges group, a product, inverts itself (masks/group.c)
    for(GList *l = ranges->points; l; l = g_list_next(l))
    {
      dt_masks_point_group_t *pt = l->data;
      if(dt_masks_point_is_marker(pt)) continue;
      if(invert) pt->state |= DT_MASKS_STATE_INVERSE;
      else pt->state &= ~DT_MASKS_STATE_INVERSE;
    }
  }
  else if(invert) bp->mask_combine |= DEVELOP_COMBINE_MASKS_POS;
}

// darktable's per-channel factor (blendif_rgb_jzczhz.c), for range_map
static float _range_factor(const float v, const gboolean invert, const float *p)
{
  float f = 0.0f;
  if(v <= p[0]) f = 0.0f;
  else if(v < p[1]) f = (v - p[0]) * p[4];
  else if(v <= p[2]) f = 1.0f;
  else if(v < p[3]) f = 1.0f - (v - p[2]) * p[5];
  return invert ? 1.0f - f : f;
}

// how much `ranges` select at each point of a width x height grid over
// the shown image, 0-255, written to `out`. when `mask` is given, intersects
// with the parent mask's alpha so the preview shows the combined selection
gboolean masks_range_map(JsonArray *ranges, const int width, const int height, const _stage_t stage,
                         const char *mask, const char *out, char **err)
{
  dt_masks_form_t *mgrp = NULL;
  if(mask)
  {
    mgrp = _mask_group(mask);
    if(!mgrp)
    {
      *err = g_strdup_printf("no mask '%s'", mask);
      return FALSE;
    }
  }
  _working_t w;
  if(!_working_at(&w, stage, err)) return FALSE;
  dt_develop_blend_params_t bp = { 0 };
  _ranges_into(&bp, ranges);
  float params[DEVELOP_BLENDIF_PARAMETER_ITEMS * DEVELOP_BLENDIF_SIZE];
  dt_develop_blendif_process_parameters(params, &bp);
  const size_t n = (size_t)width * height;
  float *pts = g_malloc(2 * n * sizeof(float));
  for(int j = 0; j < height; j++)
    for(int i = 0; i < width; i++)
    {
      pts[2 * ((size_t)j * width + i)] = (i + 0.5f) / width;
      pts[2 * ((size_t)j * width + i) + 1] = (j + 0.5f) / height;
    }
  masks_to_working(&w, pts, n);
  uint8_t *map = g_malloc(n);
  for(size_t k = 0; k < n; k++)
  {
    const int x = CLAMP((int)pts[2 * k], 0, w.roi.width - 1), y = CLAMP((int)pts[2 * k + 1], 0, w.roi.height - 1);
    float vals[_N_CHANS];
    _chan_values(&w, w.data + 4 * ((size_t)y * w.roi.width + x), vals);
    float f = 1.0f;
    for(int c = 0; c < _N_CHANS; c++)
      if(bp.blendif & (1u << _chans[c].ch))
        f *= _range_factor(vals[c], (bp.blendif >> 16) & (1u << _chans[c].ch),
                           params + DEVELOP_BLENDIF_PARAMETER_ITEMS * _chans[c].ch);
    map[k] = (uint8_t)CLAMP(f * 255.0f + 0.5f, 0.0f, 255.0f);
  }
  if(mgrp)
  {
    // prefer a non-HSL mask instance's evaluated raster mask (includes shapes,
    // parent ranges, invert, and refine); fall back to rendering the mask
    // group directly when the mask has no non-HSL instance yet
    dt_dev_pixelpipe_iop_t *on = NULL, *off = NULL;
    for(GList *l = _s.ppipe.nodes; l && !on; l = g_list_next(l))
    {
      dt_dev_pixelpipe_iop_t *pc = l->data;
      const char *tag = _mask_instance_tag(pc->module, mask);
      if(!tag || (_hsl_is_op(pc->module->op) && _hsl_tag_slot(tag) > 0)) continue;
      if(!pc->module->blend_params || masks_instance_group(pc->module) != mgrp) continue;
      if(pc->enabled) on = pc;
      else if(!off) off = pc;
    }
    if(on || off)
    {
      const gboolean prev_store = _s.ppipe.store_all_raster_masks;
      _s.ppipe.store_all_raster_masks = TRUE;
      if(!on && off) session_preview_commit(&_s.ppipe, off->module, off->module->params, off->module->blend_params, TRUE);
      int pw = 0, ph = 0;
      dt_dev_pixelpipe_get_dimensions(&_s.ppipe, &_s.dev, _s.ppipe.iwidth, _s.ppipe.iheight, &pw, &ph);
      const double scale = fmin(1.0, 768.0 / MAX(pw, ph));
      const int rw = MAX(1, floor(scale * pw)), rh = MAX(1, floor(scale * ph));
      dt_dev_pixelpipe_iop_t *mpiece = NULL;
      float *rmask = NULL;
      for(int pass = 0; pass < 2 && !rmask; pass++)
      {
        if(pass && mpiece) dt_dev_pixelpipe_cache_invalidate_later(&_s.ppipe, mpiece->module->iop_order, "range mask ");
        _s.ppipe.changed = DT_DEV_PIPE_UNCHANGED;
        session_flip_current(&_s.ppipe, scale);
        if(dt_dev_pixelpipe_process(&_s.ppipe, &_s.dev, 0, 0, rw, rh, scale, DT_DEVICE_NONE)) break;
        mpiece = NULL;
        for(GList *l = _s.ppipe.nodes; l && !mpiece; l = g_list_next(l))
        {
          dt_dev_pixelpipe_iop_t *pc = l->data;
          const char *tag = _mask_instance_tag(pc->module, mask);
          if(pc->enabled && tag && !(_hsl_is_op(pc->module->op) && _hsl_tag_slot(tag) > 0)
             && pc->module->blend_params && masks_instance_group(pc->module) == mgrp)
            mpiece = pc;
        }
        if(mpiece && mpiece->raster_masks)
          rmask = g_hash_table_lookup(mpiece->raster_masks, GINT_TO_POINTER(BLEND_RASTER_ID));
      }
      if(rmask && mpiece)
      {
        const _working_t mw_info = { .roi = mpiece->processed_roi_out, .pw = pw, .ph = ph, .piece = mpiece };
        const float opacity = fmaxf(1e-3f, mpiece->module->blend_params->opacity / 100.0f);
        float *mpts = g_malloc(2 * n * sizeof(float));
        for(int j = 0; j < height; j++)
          for(int i = 0; i < width; i++)
          {
            mpts[2 * ((size_t)j * width + i)] = (i + 0.5f) / width;
            mpts[2 * ((size_t)j * width + i) + 1] = (j + 0.5f) / height;
          }
        masks_to_working(&mw_info, mpts, n);
        const int mw = mw_info.roi.width, mh = mw_info.roi.height;
        for(size_t k = 0; k < n; k++)
        {
          const float fx = CLAMP(mpts[2 * k] - 0.5f, 0.0f, mw - 1.0f);
          const float fy = CLAMP(mpts[2 * k + 1] - 0.5f, 0.0f, mh - 1.0f);
          const int x0 = (int)fx, y0 = (int)fy, x1 = MIN(x0 + 1, mw - 1), y1 = MIN(y0 + 1, mh - 1);
          const float ax = fx - x0, ay = fy - y0;
          const float top = rmask[(size_t)y0 * mw + x0] * (1.0f - ax) + rmask[(size_t)y0 * mw + x1] * ax;
          const float bot = rmask[(size_t)y1 * mw + x0] * (1.0f - ax) + rmask[(size_t)y1 * mw + x1] * ax;
          const float alpha = CLAMP((top * (1.0f - ay) + bot * ay) / opacity, 0.0f, 1.0f);
          map[k] = (uint8_t)CLAMP(map[k] * alpha + 0.5f, 0.0f, 255.0f);
        }
        g_free(mpts);
      }
      if(!on && off) session_preview_commit(&_s.ppipe, off->module, off->module->params, off->module->blend_params, FALSE);
      _s.ppipe.store_all_raster_masks = prev_store;
    }
    else
    {
      const int mw = w.roi.width, mh = w.roi.height;
      float *pmask = dt_calloc_align_float((size_t)mw * mh);
      if(pmask)
      {
        gboolean inv = FALSE;
        float op = 100.0f, fe = 0.0f, bl = 0.0f, de = 0.0f, co = 0.0f;
        _hsl_parent_blend_props(mgrp, mask, &inv, &op, &fe, &bl, &de, &co);
        GList *saved_forms = w.piece->pipe->forms;
        w.piece->pipe->forms = _s.dev.forms;
        const int rendered = dt_masks_group_render_roi(w.piece->module, w.piece, mgrp, &w.roi, pmask, NULL);
        w.piece->pipe->forms = saved_forms;
        if(rendered)
        {
          for(size_t k = 0; k < n; k++)
          {
            const float fx = CLAMP(pts[2 * k] - 0.5f, 0.0f, mw - 1.0f);
            const float fy = CLAMP(pts[2 * k + 1] - 0.5f, 0.0f, mh - 1.0f);
            const int x0 = (int)fx, y0 = (int)fy, x1 = MIN(x0 + 1, mw - 1), y1 = MIN(y0 + 1, mh - 1);
            const float ax = fx - x0, ay = fy - y0;
            const float top = pmask[(size_t)y0 * mw + x0] * (1.0f - ax) + pmask[(size_t)y0 * mw + x1] * ax;
            const float bot = pmask[(size_t)y1 * mw + x0] * (1.0f - ax) + pmask[(size_t)y1 * mw + x1] * ax;
            float alpha = CLAMP(top * (1.0f - ay) + bot * ay, 0.0f, 1.0f);
            if(inv) alpha = 1.0f - alpha;
            map[k] = (uint8_t)CLAMP(map[k] * alpha + 0.5f, 0.0f, 255.0f);
          }
        }
        dt_free_align(pmask);
      }
    }
  }
  const gboolean ok = engine_transient_write(out, map, n, NULL, 0);
  g_free(map);
  g_free(pts);
  if(!ok) *err = g_strdup_printf("could not write '%s'", out);
  return ok;
}

// ------------------------------------------------------------ zone system
// Ansel Adams' zones on the scene-referred B&W image the mask instances
// get: zone V is middle gray, one stop per zone, 0 and X open-ended. zone
// k's soft membership is the luminance range the app sends for it, ramps
// linear in Y as blendif's are, so neighbors' weights add up to 1 and
// what the histogram counts is what a zone mask selects

#define _ZONE_GRAY 0.1845f
#define _ZONE_COUNT 11
#define _ZONE_FINE 10

// zone k's weight for luminance Y, with ramps `w` EV across
static float _zone_weight(const float Y, const int k, const float w)
{
  const float c = log2f(_ZONE_GRAY) + (k - 5);
  float f = 1.0f;
  if(k > 0)
  {
    const float a = exp2f(c - 0.5f - w / 2.0f), b = exp2f(c - 0.5f + w / 2.0f);
    f = Y <= a ? 0.0f : Y < b ? (Y - a) / (b - a) : 1.0f;
  }
  if(k < _ZONE_COUNT - 1)
  {
    const float a = exp2f(c + 0.5f - w / 2.0f), b = exp2f(c + 0.5f + w / 2.0f);
    f *= Y <= a ? 1.0f : Y < b ? (b - Y) / (b - a) : 0.0f;
  }
  return f;
}

static int _zone_cmp(const void *a, const void *b)
{
  const float x = *(const float *)a, y = *(const float *)b;
  return (x > y) - (x < y);
}

// the zone of each point of a width x height grid over the shown image,
// written to `out` as (z + 1) * 20 in a byte, and the zones' statistics
gboolean masks_zones(const int width, const int height, const float w, const _stage_t stage,
                     const char *out, JsonBuilder *b, char **err)
{
  _working_t wk;
  if(!_working_at(&wk, stage, err)) return FALSE;
  const size_t n = (size_t)width * height;
  float *pts = g_malloc(2 * n * sizeof(float));
  for(int j = 0; j < height; j++)
    for(int i = 0; i < width; i++)
    {
      pts[2 * ((size_t)j * width + i)] = (i + 0.5f) / width;
      pts[2 * ((size_t)j * width + i) + 1] = (j + 0.5f) / height;
    }
  masks_to_working(&wk, pts, n);
  uint8_t *map = g_malloc(n);
  float *zs = g_malloc(n * sizeof(float));
  double pop[_ZONE_COUNT] = { 0.0 };
  double fine[_ZONE_COUNT * _ZONE_FINE] = { 0.0 };
  double below = 0.0, above = 0.0, sum = 0.0;
  for(size_t k = 0; k < n; k++)
  {
    const int x = CLAMP((int)pts[2 * k], 0, wk.roi.width - 1), y = CLAMP((int)pts[2 * k + 1], 0, wk.roi.height - 1);
    float Y;
    dt_aligned_pixel_t JzCzhz;
    masks_blend_values(&wk, wk.data + 4 * ((size_t)y * wk.roi.width + x), &Y, JzCzhz);
    // pure black has no zone in stops; it is darker than anything shown
    const float z = CLAMP(5.0f + log2f(fmaxf(Y, 1e-9f) / _ZONE_GRAY), -1.0f, 11.75f);
    zs[k] = z;
    sum += z;
    map[k] = (uint8_t)CLAMP((z + 1.0f) * 20.0f + 0.5f, 0.0f, 255.0f);
    for(int zk = MAX(0, (int)floorf(z) - 1); zk <= MIN(_ZONE_COUNT - 1, (int)ceilf(z) + 1); zk++)
      pop[zk] += _zone_weight(Y, zk, w);
    if(z < -0.5f) below += 1.0;
    else if(z >= _ZONE_COUNT - 0.5f) above += 1.0;
    else fine[CLAMP((int)((z + 0.5f) * _ZONE_FINE), 0, _ZONE_COUNT * _ZONE_FINE - 1)] += 1.0;
  }
  const gboolean ok = engine_transient_write(out, map, n, NULL, 0);
  qsort(zs, n, sizeof(float), _zone_cmp);

  json_builder_set_member_name(b, "zones");
  json_builder_begin_array(b);
  for(int k = 0; k < _ZONE_COUNT; k++) json_builder_add_double_value(b, pop[k] / n);
  json_builder_end_array(b);
  json_builder_set_member_name(b, "fine");
  json_builder_begin_array(b);
  for(int k = 0; k < _ZONE_COUNT * _ZONE_FINE; k++) json_builder_add_double_value(b, fine[k] / n);
  json_builder_end_array(b);
  masks_add_num(b, "below", below / n);
  masks_add_num(b, "above", above / n);
  masks_add_num(b, "mean", sum / n);
  masks_add_num(b, "p5", zs[(size_t)(0.05 * (n - 1))]);
  masks_add_num(b, "p50", zs[(size_t)(0.50 * (n - 1))]);
  masks_add_num(b, "p95", zs[(size_t)(0.95 * (n - 1))]);
  masks_add_num(b, "gray", _ZONE_GRAY);

  g_free(zs);
  g_free(map);
  g_free(pts);
  if(!ok) *err = g_strdup_printf("could not write '%s'", out);
  return ok;
}

static dt_dev_pixelpipe_iop_t *_mask_carrier(GPtrArray **muted)
{
  dt_iop_module_t *anchor = dt_iop_get_module_by_op_priority(_s.dev.iop, _MASK_ANCHOR, 0);
  dt_dev_pixelpipe_iop_t *anchor_piece = anchor ? session_piece(&_s.ppipe, anchor) : NULL;
  if(anchor_piece && !anchor_piece->enabled && (anchor->flags() & IOP_FLAGS_SUPPORTS_BLENDING))
    return anchor_piece;
  dt_dev_pixelpipe_iop_t *fallback = NULL;
  gboolean past_anchor = anchor == NULL;
  GPtrArray *between = g_ptr_array_new();
  for(GList *n = _s.ppipe.nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *pc = n->data;
    if(!past_anchor)
    {
      if(pc->module == anchor) past_anchor = TRUE;
      continue;
    }
    const char *op = pc->module->op;
    if(!g_strcmp0(op, "sigmoid") || !g_strcmp0(op, "agx") || !g_strcmp0(op, "filmicrgb")
       || !g_strcmp0(op, "filmic") || !g_strcmp0(op, "basecurve") || !g_strcmp0(op, "colorout"))
      break;
    if((pc->module->flags() & IOP_FLAGS_SUPPORTS_BLENDING)
       && dt_develop_blend_default_module_blend_colorspace(pc->module) == DEVELOP_BLEND_CS_RGB_SCENE)
    {
      if(!pc->enabled && !masks_instance_owner(pc->module))
      {
        *muted = between;
        return pc;
      }
      if(!fallback) fallback = pc;
    }
    if(pc->enabled && masks_instance_owner(pc->module)) g_ptr_array_add(between, pc);
  }
  g_ptr_array_free(between, TRUE);
  if(fallback) return fallback;
  if(anchor_piece && (anchor->flags() & IOP_FLAGS_SUPPORTS_BLENDING)) return anchor_piece;
  for(GList *n = _s.ppipe.nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *pc = n->data;
    if((pc->module->flags() & IOP_FLAGS_SUPPORTS_BLENDING) && !pc->enabled) return pc;
  }
  return NULL;
}

// mask `name` as darktable makes it, refinements and all, 0-255 over a
// width x height grid of the shown image, written to `out`: the mask of the
// first instance of it that is on, kept by the preview pipe (it stores every
// piece's mask), without the instance's opacity. with `op` instead of a
// name ("diffuse#sharpen"), that module's own mask, such as the whole-image
// one its details threshold refines (_write_details()).
// when `!op` and no instance carries the mask yet, a scene-referred module
// on `_s.ppipe` temporarily renders the group (with `invert` if given) and
// is restored before returning so history and subsequent renders stay clean.
// with `scale` > 0, the map is of a window instead, as session_render() places
// one: *width x *height at (x, y) of the image scaled by `scale`, one point
// per pixel, made at that scale. refinements depend on the scale (the
// feather's window grows with its square root, the detail mask is found
// at the pipe's size), so this is the mask a render of that view used.
// the window is clipped to the image, and *width, *height say what is left
// cached warped scharr gradient map for whole-image detail-only mask previews
// (Sharpening Masking / NR Detail ⌥-drag). keyed on the photo, grid size,
// pre-demosaic/demosaic pieces and downstream distortion pieces so dragging
// blend.details applies only the threshold sigmoid (+ small blur) on the
// preview grid without rerunning diffuse, agx or full-res mask distortion
typedef struct
{
  dt_hash_t key;
  int width;
  int height;
  float blur_sigma;
  float *scharr;
} _detail_map_cache_t;

static _detail_map_cache_t _detail_cache = { 0 };

void masks_detail_cache_clear(void)
{
  g_free(_detail_cache.scharr);
  memset(&_detail_cache, 0, sizeof(_detail_cache));
}

static gboolean _is_pure_detail_mask(const dt_iop_module_t *mod)
{
  const dt_develop_blend_params_t *bp = mod ? mod->blend_params : NULL;
  if(!bp || !mod->enabled) return FALSE;
  return bp->mask_mode == (DEVELOP_MASK_ENABLED | DEVELOP_MASK_FLEXI)
         && bp->mask_id == 0
         && (bp->blendif & 0xffffu) == 0
         && bp->mask_combine == 0
         && feqf(bp->feathering_radius, 0.0f, 1e-6f)
         && feqf(bp->blur_radius, 0.0f, 1e-6f)
         && feqf(bp->contrast, 0.0f, 1e-6f)
         && feqf(bp->brightness, 0.0f, 1e-6f)
         && !feqf(bp->details, 0.0f, 1e-6f);
}

// 1 = handled, 0 = fall back to full mask_map, -1 = error (err set)
static int _detail_mask_map(dt_iop_module_t *mod, const int gw, const int gh, const char *out, char **err)
{
  const gboolean raw_img = dt_image_is_raw(&_s.ppipe.image) || dt_image_is_mono_sraw(&_s.ppipe.image);
  dt_dev_pixelpipe_iop_t *producer = NULL;
  for(GList *n = _s.ppipe.nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *pc = n->data;
    if(!pc->enabled) continue;
    if(raw_img ? dt_iop_module_is(pc->module, "demosaic") : dt_iop_module_is(pc->module, "rawprepare"))
    {
      producer = pc;
      break;
    }
  }
  if(!producer) return 0;

  int pw = 0, ph = 0;
  dt_dev_pixelpipe_get_dimensions(&_s.ppipe, &_s.dev, _s.ppipe.iwidth, _s.ppipe.iheight, &pw, &ph);
  if(pw <= 0 || ph <= 0) return 0;
  const double scale = fmin(1.0, 768.0 / MAX(pw, ph));
  session_flip_current(&_s.ppipe, scale);

  // key on everything that affects scharr or its geometry in the shown frame
  dt_hash_t key = dt_hash(DT_INITHASH, &_s.imgid, sizeof(_s.imgid));
  const int dims[6] = { gw, gh, pw, ph, _s.iop_gen, (int)_s.dev.image_storage.orientation };
  key = dt_hash(key, dims, sizeof(dims));
  gboolean past_producer = FALSE;
  for(GList *n = _s.ppipe.nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *pc = n->data;
    if(!pc->enabled)
    {
      if(pc == producer) past_producer = TRUE;
      continue;
    }
    const gboolean distorts = pc->module->distort_transform || pc->module->distort_backtransform
                              || pc->module->distort_mask;
    if(!past_producer || distorts)
    {
      const int order = pc->module->iop_order;
      key = dt_hash(key, &order, sizeof(order));
      key = dt_hash(key, &pc->hash, sizeof(pc->hash));
      if(pc->module->params && pc->module->params_size > 0)
        key = dt_hash(key, pc->module->params, pc->module->params_size);
    }
    if(pc == producer) past_producer = TRUE;
  }

  const size_t n = (size_t)gw * gh;
  if(!_detail_cache.scharr || _detail_cache.key != key || _detail_cache.width != gw || _detail_cache.height != gh)
  {
    // mute heavy non-distorting modules after the scharr producer while
    // populating scharr + distortion ROIs on _s.ppipe
    GPtrArray *muted = g_ptr_array_new();
    int first_muted_order = INT_MAX;
    gboolean after = FALSE;
    for(GList *l = _s.ppipe.nodes; l; l = g_list_next(l))
    {
      dt_dev_pixelpipe_iop_t *pc = l->data;
      if(pc == producer)
      {
        after = TRUE;
        continue;
      }
      if(!after || !pc->enabled) continue;
      if(pc->module->distort_transform || pc->module->distort_backtransform || pc->module->distort_mask) continue;
      if(pc->module->flags() & IOP_FLAGS_NO_HISTORY_STACK) continue;
      if(dt_iop_module_is(pc->module, "colorin") || dt_iop_module_is(pc->module, "colorout")
         || dt_iop_module_is(pc->module, "gamma") || dt_iop_module_is(pc->module, "finalscale"))
        continue;
      g_ptr_array_add(muted, pc);
      if(pc->module->iop_order < first_muted_order) first_muted_order = pc->module->iop_order;
      pc->enabled = FALSE;
    }

    const int rw = MAX(1, floor(scale * pw)), rh = MAX(1, floor(scale * ph));
    gboolean failed = FALSE;
    for(int pass = 0; pass < 2; pass++)
    {
      if(pass) dt_dev_pixelpipe_cache_invalidate_later(&_s.ppipe, producer->module->iop_order, "detail map ");
      _s.ppipe.changed = DT_DEV_PIPE_UNCHANGED;
      _s.ppipe.want_detail_mask = TRUE;
      if(dt_dev_pixelpipe_process(&_s.ppipe, &_s.dev, 0, 0, rw, rh, scale, DT_DEVICE_NONE))
      {
        failed = TRUE;
        break;
      }
      if(_s.ppipe.scharr.data) break;
    }

    for(guint i = 0; i < muted->len; i++)
    {
      dt_dev_pixelpipe_iop_t *pc = g_ptr_array_index(muted, i);
      pc->enabled = TRUE;
    }
    if(muted->len > 0)
      dt_dev_pixelpipe_cache_invalidate_later(&_s.ppipe, first_muted_order, "detail map ");
    g_ptr_array_free(muted, TRUE);

    if(failed || !_s.ppipe.scharr.data) return 0;

    float *pts = g_malloc(2 * n * sizeof(float));
    for(int j = 0; j < gh; j++)
      for(int i = 0; i < gw; i++)
      {
        pts[2 * ((size_t)j * gw + i)] = (float)((i + 0.5) * pw / gw);
        pts[2 * ((size_t)j * gw + i) + 1] = (float)((j + 0.5) * ph / gh);
      }
    if(!dt_dev_distort_backtransform_plus(&_s.dev, &_s.ppipe, producer->module->iop_order,
                                          DT_DEV_TRANSFORM_DIR_FORW_EXCL, pts, n))
    {
      g_free(pts);
      return 0;
    }

    const dt_dev_detail_mask_t *dm = &_s.ppipe.scharr;
    const int sw = dm->roi.width, sh = dm->roi.height;
    if(sw <= 0 || sh <= 0)
    {
      g_free(pts);
      return 0;
    }
    const float rscale = dm->roi.scale;
    const float rx = (float)dm->roi.x, ry = (float)dm->roi.y;
    float *warped = g_malloc(n * sizeof(float));
    // Nearest-neighbor sampling of scharr avoids smearing sharp edge spikes
    // across neighbors before the nonlinear sigmoid threshold (which would
    // otherwise thicken edges: sigmoid(0.5 * edge) ~ 1 instead of 0.5).
    for(size_t k = 0; k < n; k++)
    {
      const int sx = CLAMP((int)floorf(pts[2 * k] * rscale - rx), 0, sw - 1);
      const int sy = CLAMP((int)floorf(pts[2 * k + 1] * rscale - ry), 0, sh - 1);
      warped[k] = dm->data[(size_t)sy * sw + sx];
    }
    g_free(pts);
    g_free(_detail_cache.scharr);
    _detail_cache.scharr = warped;
    _detail_cache.key = key;
    _detail_cache.width = gw;
    _detail_cache.height = gh;
    _detail_cache.blur_sigma = 2.0f * (float)gw / (float)MAX(1, sw);
  }

  const float level = mod->blend_params->details;
  const gboolean detail = (level > 0.0f);
  const float threshold = 0.005f * (detail ? level * level : 1.0f - sqrtf(fabsf(level)));
  float *tmp = dt_alloc_align_float(n);
  const gboolean do_blur = _detail_cache.blur_sigma >= 0.35f;
  float *blurred = do_blur ? dt_alloc_align_float(n) : NULL;
  if(!tmp || (do_blur && !blurred))
  {
    dt_free_align(tmp);
    dt_free_align(blurred);
    *err = g_strdup("out of memory");
    return -1;
  }
  dt_masks_calc_detail_blend(_detail_cache.scharr, tmp, n, threshold, detail);
  const float *src = tmp;
  if(blurred)
  {
    dt_gaussian_fast_blur(tmp, blurred, gw, gh, _detail_cache.blur_sigma, 0.0f, 1.0f, 1);
    src = blurred;
  }
  uint8_t *map = g_malloc(n);
  for(size_t k = 0; k < n; k++)
    map[k] = (uint8_t)CLAMP(src[k] * 255.0f + 0.5f, 0.0f, 255.0f);
  const gboolean ok = engine_transient_write(out, map, n, NULL, 0);
  g_free(map);
  dt_free_align(tmp);
  dt_free_align(blurred);
  if(!ok)
  {
    *err = g_strdup_printf("could not write '%s'", out);
    return -1;
  }
  return 1;
}

gboolean masks_mask_map(const char *name, const char *op, const gboolean invert, int *width, int *height,
                        const double vscale, const int vx, const int vy, const char *out, char **err)
{
  dt_masks_form_t *grp = name ? _mask_group(name) : NULL;
  dt_iop_module_t *mod = NULL;
  if(op)
  {
    const char *hash = strchr(op, '#');
    gchar *base = hash ? g_strndup(op, hash - op) : g_strdup(op);
    mod = hash ? session_find_named(base, hash + 1) : session_module(base, err);
    g_free(base);
    if(!mod)
    {
      if(!*err) *err = g_strdup_printf("no module '%s'", op);
      return FALSE;
    }
    // without a mask the pipe may still hold an earlier one
    if(!mod->blend_params || mod->blend_params->mask_mode <= DEVELOP_MASK_ENABLED)
    {
      *err = g_strdup_printf("'%s' has no mask", op);
      return FALSE;
    }
    name = op;
  }
  else if(!grp)
  {
    *err = g_strdup_printf("no mask '%s'", name ? name : "(none)");
    return FALSE;
  }
  if(!session_ppipe_ready(err)) return FALSE;
  if(mod && !mod->enabled)
  {
    *err = g_strdup_printf("mask '%s' drives nothing that is on", name);
    return FALSE;
  }
  if(mod && vscale <= 0.0 && _is_pure_detail_mask(mod))
  {
    const int fast = _detail_mask_map(mod, *width, *height, out, err);
    if(fast != 0) return fast > 0;
  }
  const gboolean prev_store = _s.ppipe.store_all_raster_masks;
  _s.ppipe.store_all_raster_masks = TRUE;
  gboolean ok = FALSE;
  dt_dev_pixelpipe_iop_t *temp_off = NULL;
  dt_dev_pixelpipe_iop_t *carrier = NULL;
  gboolean carrier_prev_enabled = FALSE;
  GPtrArray *muted = NULL;
  dt_masks_form_t *temp_ranges = NULL;
  GArray *saved_range_states = NULL;
  // a mask with no adjustment yet has either an instance that is off
  // (holding refinements, session.ts REFINE_CARRIER) or no instance at all;
  // either way, it is enabled/attached temporarily on the preview pipe alone
  // and completely restored before returning
  if(!mod)
  {
    dt_dev_pixelpipe_iop_t *on = NULL, *off = NULL;
    for(GList *n = _s.ppipe.nodes; n && !on; n = g_list_next(n))
    {
      dt_dev_pixelpipe_iop_t *pc = n->data;
      const dt_develop_blend_params_t *bp = pc->module->blend_params;
      if(!bp || masks_instance_group(pc->module) != grp || !_mask_instance_tag(pc->module, name)) continue;
      if(pc->enabled) on = pc;
      else if(!off) off = pc;
    }
    if(!on && off)
    {
      temp_off = off;
      session_preview_commit(&_s.ppipe, off->module, off->module->params, off->module->blend_params, TRUE);
    }
    else if(!on && !off)
    {
      carrier = _mask_carrier(&muted);
      if(!carrier)
      {
        *err = g_strdup_printf("no module to render mask '%s'", name);
        goto cleanup;
      }
      for(guint i = 0; muted && i < muted->len; i++)
      {
        dt_dev_pixelpipe_iop_t *pc = g_ptr_array_index(muted, i);
        pc->enabled = FALSE;
      }
      dt_iop_module_t *cm = carrier->module;
      carrier_prev_enabled = carrier->enabled;
      const dt_develop_blend_colorspace_t cst = dt_develop_blend_default_module_blend_colorspace(cm);
      dt_masks_form_t *ranges = cst == DEVELOP_BLEND_CS_RGB_SCENE ? _ranges_group(grp) : NULL;
      const dt_masks_point_group_t *mk = dt_masks_group_marker(grp);
      const gboolean mk_inv = mk && (mk->state & DT_MASKS_STATE_OP_INVERT);
      const gboolean eff_inv = invert || mk_inv;
      dt_develop_blend_params_t tmp_blend = *cm->default_blendop_params;
      tmp_blend.blend_cst = cst;
      tmp_blend.blendif = 0;
      memset(tmp_blend.blendif_parameters, 0, sizeof(tmp_blend.blendif_parameters));
      memset(tmp_blend.blendif_boost_factors, 0, sizeof(tmp_blend.blendif_boost_factors));
      tmp_blend.mask_mode = DEVELOP_MASK_ENABLED | DEVELOP_MASK_FLEXI;
      tmp_blend.mask_id = (ranges ? ranges : grp)->formid;
      tmp_blend.mask_combine &= ~(DEVELOP_COMBINE_INV | DEVELOP_COMBINE_MASKS_POS | DEVELOP_COMBINE_INCL);
      tmp_blend.opacity = 100.0f;
      if(ranges && _channels_group(grp))
      {
        temp_ranges = ranges;
        saved_range_states = g_array_new(FALSE, FALSE, sizeof(int));
        for(GList *l = ranges->points; l; l = g_list_next(l))
        {
          dt_masks_point_group_t *pt = l->data;
          if(dt_masks_point_is_marker(pt)) continue;
          g_array_append_val(saved_range_states, pt->state);
          const gboolean pt_inv = (dt_masks_get_from_id(&_s.dev, pt->formid) == grp && mk_inv) ? !eff_inv : eff_inv;
          if(pt_inv) pt->state |= DT_MASKS_STATE_INVERSE;
          else pt->state &= ~DT_MASKS_STATE_INVERSE;
        }
      }
      else if(invert && !mk_inv)
        tmp_blend.mask_combine |= DEVELOP_COMBINE_MASKS_POS;
      session_preview_commit(&_s.ppipe, cm, carrier_prev_enabled ? cm->params : cm->default_params, &tmp_blend, TRUE);
    }
  }
  int pw = 0, ph = 0;
  dt_dev_pixelpipe_get_dimensions(&_s.ppipe, &_s.dev, _s.ppipe.iwidth, _s.ppipe.iheight, &pw, &ph);
  const double scale = vscale > 0.0 ? vscale : fmin(1.0, 768.0 / MAX(pw, ph));
  int ox = 0, oy = 0, rw = MAX(1, floor(scale * pw)), rh = MAX(1, floor(scale * ph));
  if(vscale > 0.0)
  {
    *width = MAX(1, MIN(*width, rw));
    *height = MAX(1, MIN(*height, rh));
    ox = CLAMP(vx, 0, rw - *width);
    oy = CLAMP(vy, 0, rh - *height);
    rw = *width;
    rh = *height;
  }
  dt_dev_pixelpipe_iop_t *piece = NULL;
  float *mask = NULL;
  // a piece served from the cache keeps no mask: the second pass makes it
  // run again
  for(int pass = 0; pass < 2 && !mask; pass++)
  {
    if(pass) dt_dev_pixelpipe_cache_invalidate_later(&_s.ppipe, piece->module->iop_order, "mask map ");
    _s.ppipe.changed = DT_DEV_PIPE_UNCHANGED;
    session_flip_current(&_s.ppipe, scale);
    if(dt_dev_pixelpipe_process(&_s.ppipe, &_s.dev, ox, oy, rw, rh, scale, DT_DEVICE_NONE))
    {
      *err = g_strdup("the mask render failed");
      goto cleanup;
    }
    piece = NULL;
    for(GList *n = _s.ppipe.nodes; n && !piece; n = g_list_next(n))
    {
      dt_dev_pixelpipe_iop_t *pc = n->data;
      const dt_develop_blend_params_t *bp = pc->module->blend_params;
      if(mod ? pc->enabled && pc->module == mod
             : carrier ? pc == carrier
             : pc->enabled && bp && masks_instance_group(pc->module) == grp && _mask_instance_tag(pc->module, name))
        piece = pc;
    }
    if(!piece)
    {
      *err = g_strdup_printf("mask '%s' drives nothing that is on", name);
      goto cleanup;
    }
    mask = piece->raster_masks ? g_hash_table_lookup(piece->raster_masks, GINT_TO_POINTER(BLEND_RASTER_ID)) : NULL;
  }
  if(!mask)
  {
    *err = g_strdup_printf("no mask kept for '%s'", name);
    goto cleanup;
  }
  const _working_t w = { .roi = piece->processed_roi_out, .pw = pw, .ph = ph, .piece = piece };
  const dt_develop_blend_params_t *pbp = piece->blendop_data;
  const float opacity = fmaxf(1e-3f, pbp->opacity / 100.0f);
  const int gw = *width, gh = *height;
  const size_t n = (size_t)gw * gh;
  // the grid's points as fractions of the whole shown image
  const double ux = vscale > 0.0 ? 1.0 / (scale * pw) : 1.0 / gw;
  const double uy = vscale > 0.0 ? 1.0 / (scale * ph) : 1.0 / gh;
  float *pts = g_malloc(2 * n * sizeof(float));
  for(int j = 0; j < gh; j++)
    for(int i = 0; i < gw; i++)
    {
      pts[2 * ((size_t)j * gw + i)] = (ox + i + 0.5) * ux;
      pts[2 * ((size_t)j * gw + i) + 1] = (oy + j + 0.5) * uy;
    }
  masks_to_working(&w, pts, n);
  uint8_t *map = g_malloc(n);
  // bilinear: the grid is finer than the pipe's mask at times, and nearest
  // points would show its pixels as steps
  const int mw = w.roi.width, mh = w.roi.height;
  for(size_t k = 0; k < n; k++)
  {
    const float fx = CLAMP(pts[2 * k] - 0.5f, 0.0f, mw - 1.0f), fy = CLAMP(pts[2 * k + 1] - 0.5f, 0.0f, mh - 1.0f);
    const int x0 = (int)fx, y0 = (int)fy, x1 = MIN(x0 + 1, mw - 1), y1 = MIN(y0 + 1, mh - 1);
    const float ax = fx - x0, ay = fy - y0;
    const float top = mask[(size_t)y0 * mw + x0] * (1.0f - ax) + mask[(size_t)y0 * mw + x1] * ax;
    const float bot = mask[(size_t)y1 * mw + x0] * (1.0f - ax) + mask[(size_t)y1 * mw + x1] * ax;
    const float v = (top * (1.0f - ay) + bot * ay) / opacity;
    map[k] = (uint8_t)CLAMP(v * 255.0f + 0.5f, 0.0f, 255.0f);
  }
  ok = engine_transient_write(out, map, n, NULL, 0);
  g_free(map);
  g_free(pts);
  if(!ok) *err = g_strdup_printf("could not write '%s'", out);
cleanup:
  if(saved_range_states && temp_ranges)
  {
    guint idx = 0;
    for(GList *l = temp_ranges->points; l && idx < saved_range_states->len; l = g_list_next(l))
    {
      dt_masks_point_group_t *pt = l->data;
      if(dt_masks_point_is_marker(pt)) continue;
      pt->state = g_array_index(saved_range_states, int, idx++);
    }
    g_array_free(saved_range_states, TRUE);
  }
  if(carrier)
  {
    int inv_order = carrier->module->iop_order;
    if(carrier->raster_masks) g_hash_table_remove(carrier->raster_masks, GINT_TO_POINTER(BLEND_RASTER_ID));
    session_preview_commit(&_s.ppipe, carrier->module, carrier->module->params, carrier->module->blend_params, carrier_prev_enabled);
    for(guint i = 0; muted && i < muted->len; i++)
    {
      dt_dev_pixelpipe_iop_t *pc = g_ptr_array_index(muted, i);
      pc->enabled = TRUE;
      inv_order = MIN(inv_order, pc->module->iop_order);
    }
    dt_dev_pixelpipe_cache_invalidate_later(&_s.ppipe, inv_order, "mask map ");
  }
  if(muted) g_ptr_array_free(muted, TRUE);
  if(temp_off)
  {
    if(temp_off->raster_masks) g_hash_table_remove(temp_off->raster_masks, GINT_TO_POINTER(BLEND_RASTER_ID));
    session_preview_commit(&_s.ppipe, temp_off->module, temp_off->module->params, temp_off->module->blend_params, FALSE);
    dt_dev_pixelpipe_cache_invalidate_later(&_s.ppipe, temp_off->module->iop_order, "mask map ");
  }
  _s.ppipe.store_all_raster_masks = prev_store;
  return ok;
}

// the ranges in an instance's blend parameters, as _apply_ranges() takes them
// whether blend parameters are exactly what _ranges_into makes of a
// luminance and a color range; anything else (darktable's own parametric
// masks, the app's parametric component) reads back as a parametric one
static gboolean _simple_ranges(const dt_develop_blend_params_t *bp)
{
  const float *p = bp->blendif_parameters;
  const uint32_t on = bp->blendif & 0xffffu, inv = bp->blendif >> 16;
  const uint32_t gray = 1u << DEVELOP_BLENDIF_GRAY_in, cz = 1u << DEVELOP_BLENDIF_Cz_in,
                 hz = 1u << DEVELOP_BLENDIF_hz_in;
  if(on & ~(gray | cz | hz)) return FALSE;
  if(!(on & cz) != !(on & hz)) return FALSE;
  if(on & gray)
  {
    const float *g = p + 4 * DEVELOP_BLENDIF_GRAY_in;
    if(inv & gray) return FALSE;
    const gboolean open_lo = g[0] <= 0.0f && g[1] <= 0.0f, open_hi = g[2] >= 1.0f && g[3] >= 1.0f;
    // one feather, in EV, for both ends
    const float flo = open_lo ? NAN : log2f(fmaxf(g[1], 1e-9f) / fmaxf(g[0], 1e-9f));
    const float fhi = open_hi ? NAN : log2f(fmaxf(g[3], 1e-9f) / fmaxf(g[2], 1e-9f));
    if((!open_lo && flo < 0.049f) || (!open_hi && fhi < 0.049f)) return FALSE;
    if(!open_lo && !open_hi && fabsf(flo - fhi) > 1e-3f) return FALSE;
  }
  if(on & hz)
  {
    const float *h = p + 4 * DEVELOP_BLENDIF_hz_in, *c = p + 4 * DEVELOP_BLENDIF_Cz_in;
    if(inv & cz) return FALSE;
    if(fabsf((h[1] - h[0]) - (h[3] - h[2])) > 1e-4f) return FALSE;
    // the chroma floor: half way up from 0, open at the top
    if(fabsf(c[0] * 2.0f - c[1]) > 1e-5f || c[2] != c[3]) return FALSE;
  }
  return TRUE;
}

static void _ranges_json(JsonBuilder *b, const dt_develop_blend_params_t *bp)
{
  const float *p = bp->blendif_parameters;
  const float *boost = bp->blendif_boost_factors;
  // _chans are scene-referred RGB's; another space's channels mean other things
  if(bp->blend_cst != DEVELOP_BLEND_CS_RGB_SCENE) return;
  if(!_simple_ranges(bp))
  {
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "parametric");
    json_builder_set_member_name(b, "channels");
    json_builder_begin_object(b);
    for(int c = 0; c < _N_CHANS; c++)
    {
      const int ch = _chans[c].ch;
      if(!(bp->blendif & (1u << ch))) continue;
      json_builder_set_member_name(b, _chans[c].name);
      json_builder_begin_object(b);
      json_builder_set_member_name(b, "p");
      json_builder_begin_array(b);
      for(int k = 0; k < 4; k++) json_builder_add_double_value(b, p[4 * ch + k]);
      json_builder_end_array(b);
      json_builder_set_member_name(b, "invert");
      json_builder_add_boolean_value(b, (bp->blendif >> 16) & (1u << ch));
      masks_add_num(b, "boost", boost[ch]);
      json_builder_end_object(b);
    }
    json_builder_end_object(b);
    json_builder_end_object(b);
    return;
  }
  if(bp->blendif & (1u << DEVELOP_BLENDIF_GRAY_in))
  {
    const int c = DEVELOP_BLENDIF_GRAY_in;
    const float k = exp2f(boost[c]);
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "luminance");
    const gboolean open_lo = p[4 * c] <= 0.0f && p[4 * c + 1] <= 0.0f;
    const gboolean open_hi = p[4 * c + 2] >= 1.0f && p[4 * c + 3] >= 1.0f;
    if(open_lo)
    {
      json_builder_set_member_name(b, "lo");
      json_builder_add_null_value(b);
    }
    else
      masks_add_num(b, "lo", log2f(fmaxf(p[4 * c + 1] * k, 1e-9f)));
    if(open_hi)
    {
      json_builder_set_member_name(b, "hi");
      json_builder_add_null_value(b);
    }
    else
      masks_add_num(b, "hi", log2f(fmaxf(p[4 * c + 2] * k, 1e-9f)));
    // with the low end open, the feather is the high end's
    masks_add_num(b, "feather", open_lo
             ? log2f(fmaxf(p[4 * c + 3], 1e-9f) / fmaxf(p[4 * c + 2], 1e-9f))
             : log2f(fmaxf(p[4 * c + 1], 1e-9f) / fmaxf(p[4 * c + 0], 1e-9f)));
    json_builder_end_object(b);
  }
  if(bp->blendif & (1u << DEVELOP_BLENDIF_hz_in))
  {
    const int c = DEVELOP_BLENDIF_hz_in;
    const gboolean inv = (bp->blendif >> 16) & (1u << c);
    const float k = exp2f(boost[c]);
    const float l0 = p[4 * c] * k, l1 = p[4 * c + 1] * k, l2 = p[4 * c + 2] * k, l3 = p[4 * c + 3] * k;
    const float f = l1 - l0, mid = (l1 + l2) / 2.0f;
    const float h = inv ? (mid < 0.5f ? mid + 0.5f : mid - 0.5f) : mid;
    const float w = inv ? 0.5f - (l2 - l1) / 2.0f - f : (l2 - l1) / 2.0f;
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "type");
    json_builder_add_string_value(b, "color");
    masks_add_num(b, "hue", h);
    masks_add_num(b, "width", w);
    masks_add_num(b, "feather", f);
    (void)l3;
    if(bp->blendif & (1u << DEVELOP_BLENDIF_Cz_in))
      masks_add_num(b, "chroma", p[4 * DEVELOP_BLENDIF_Cz_in + 1] * exp2f(boost[DEVELOP_BLENDIF_Cz_in]));
    json_builder_end_object(b);
  }
}

// attach mask `name` to an instance; `invert` flips where it applies
gboolean masks_attach_mask(dt_iop_module_t *m, const char *name, const gboolean invert, char **err)
{
  // a shared instance's mask is the combined one, whatever a client mask
  // is called
  const gboolean shared = g_str_has_prefix(m->multi_name, _SHARED_PREFIX);
  dt_masks_form_t *grp = shared ? _combined_group(name) : _mask_group(name);
  if(!grp)
  {
    *err = g_strdup_printf("no mask '%s'", name);
    return FALSE;
  }
  if(!(m->flags() & IOP_FLAGS_SUPPORTS_BLENDING))
  {
    *err = g_strdup_printf("'%s' cannot take a mask", m->op);
    return FALSE;
  }
  if(_hsl_is_op(m->op) && _hsl_tag_slot(_mask_instance_tag(m, name)) > 0)
    _hsl_refresh_mask_group(m, grp, name, invert);
  else
    _apply_ranges(m, grp, invert);
  // a ranges group takes the inversion on its members, which no piece's
  // cache hash sees (as in masks_mask)
  masks_invalidate_from(m->iop_order, "invert ");
  return TRUE;
}
