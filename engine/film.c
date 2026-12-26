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

// film simulation: the stock list and the stock fetch, with the name hashing and ordering they share

#include "engine.h"

// ------------------------------------------------------- film simulation

// spektrafilm's identity for a stock (spektrafilm.c, _name_hash()): params
// name the film and the paper by this hash of the stock's name, so the
// panel's lists must hash exactly as the module does
static uint32_t _sf_name_hash(const char *s)
{
  const dt_hash_t h = dt_hash(DT_INITHASH, s, strlen(s));
  const uint32_t h32 = (uint32_t)(h ^ (h >> 32));
  return h32 ? h32 : 1;
}

// the module's display names, trimmed as its combobox has them
// (spektrafilm.c, _shorten_name())
static void _sf_shorten(char *s)
{
  static const char *const filler[] = { " Professional", " Negative Film", " Reversal Film" };
  for(size_t f = 0; f < G_N_ELEMENTS(filler); f++)
  {
    char *at = strstr(s, filler[f]);
    if(!at) continue;
    const size_t flen = strlen(filler[f]);
    memmove(at, at + flen, strlen(at + flen) + 1);
  }
}

// natural order, numbers by value, as the module sorts its lists
// (spektrafilm.c, _nat_cmp())
static int _sf_nat_cmp(const char *a, const char *b)
{
  for(;;)
  {
    if(*a == 0) return *b == 0 ? 0 : -1;
    if(*b == 0) return 1;
    const int da = (unsigned)*a - '0' < 10u, db = (unsigned)*b - '0' < 10u;
    if(da && db)
    {
      unsigned long va = 0, vb = 0;
      while((unsigned)*a - '0' < 10u) { va = va * 10 + (*a - '0'); a++; }
      while((unsigned)*b - '0' < 10u) { vb = vb * 10 + (*b - '0'); b++; }
      if(va != vb) return va < vb ? -1 : 1;
    }
    else if(da != db)
      return da ? -1 : 1;
    else
    {
      const int ca = g_ascii_tolower(*a), cb = g_ascii_tolower(*b);
      if(ca != cb) return ca < cb ? -1 : 1;
      a++;
      b++;
    }
  }
}

typedef struct _sf_stock_t
{
  char stock[128], name[128], target_print[128];
  gboolean printing, positive, bw;
  double dev_times[SF_MAX_DEV_TIMES];
  int n_dev;
  uint32_t hash;
} _sf_stock_t;

static gint _sf_stock_cmp(gconstpointer a, gconstpointer b)
{
  return _sf_nat_cmp(((const _sf_stock_t *)a)->name, ((const _sf_stock_t *)b)->name);
}

// a download that finished since the last look: the module loads the new
// pack at its next process(), but the pipes' caches still hold renders
// made without it, under the same hashes
static guint _sf_gen_seen = 0;
static void _sf_follow_pack(void)
{
  const guint gen = sf_fetch_generation();
  if(gen == _sf_gen_seen) return;
  _sf_gen_seen = gen;
  if(!_s.open) return;
  const dt_iop_module_t *m = dt_iop_get_module_by_op_priority(_s.dev.iop, "spektrafilm", 0);
  if(!m) return;
  masks_invalidate_from(m->iop_order, "spektrafilm pack ");
  session_changed(DT_DEV_PIPE_SYNCH);
}

// ---- the packs to choose from. darktable renders new edits from one pack:
// the one default_pack names, else a published one. Immage adds packs beside
// darktable's (film_packs.rs) and names the chosen one here
#define _SF_DEFAULT_PACK "plugins/darkroom/spektrafilm/default_pack"
#define _SF_PUBLISHED "plugins/darkroom/spektrafilm/published_packs"
// written into a pack Immage added, which is what lets it be removed again
#define _SF_ADDED_MARK "immage-pack.json"

static gboolean _sf_pack_id(const char *s)
{
  return s && strlen(s) == 8 && strspn(s, "0123456789abcdef") == 8;
}

// the pack new edits use, "" for darktable's own choice. not a --conf at
// start: an override wins over every later change (conf.c, _conf_get_var())
gboolean film_use_pack(const char *id)
{
  if(!id || (*id && !_sf_pack_id(id))) return FALSE;
  gchar *old = dt_conf_get_string(_SF_DEFAULT_PACK);
  const gboolean same = !g_strcmp0(old, id);
  g_free(old);
  if(same) return TRUE;
  // spektra_fetch.c reads this value without a copy on the pipes' threads,
  // and setting it would free it under them: the replaced string is taken
  // out of the table and kept, nine bytes for each switch
  gpointer key = NULL, value = NULL;
  dt_pthread_mutex_lock(&darktable.conf->mutex);
  if(g_hash_table_lookup_extended(darktable.conf->table, _SF_DEFAULT_PACK, &key, &value))
    g_hash_table_steal(darktable.conf->table, _SF_DEFAULT_PACK);
  g_hash_table_insert(darktable.conf->table, g_strdup(_SF_DEFAULT_PACK), g_strdup(id));
  dt_pthread_mutex_unlock(&darktable.conf->mutex);
  g_free(key);
  return TRUE;
}

static void _sf_profile_names(JsonBuilder *b, const char *member, const char *dir)
{
  json_builder_set_member_name(b, member);
  json_builder_begin_array(b);
  gchar *profdir = g_build_filename(dir, "profiles", NULL);
  GDir *gd = g_dir_open(profdir, 0, NULL);
  const char *fn;
  while(gd && (fn = g_dir_read_name(gd)))
  {
    if(!g_str_has_suffix(fn, ".json")) continue;
    gchar *stock = g_strndup(fn, strlen(fn) - strlen(".json"));
    json_builder_add_string_value(b, stock);
    g_free(stock);
  }
  if(gd) g_dir_close(gd);
  g_free(profdir);
  json_builder_end_array(b);
}

// the pack at `dir` as new edits record it, null for none: { dir, pack_hash,
// lut_hash }, with its stocks when asked
static void _sf_default_pack(JsonBuilder *b, const char *member, const char *dir, const gboolean stocks)
{
  json_builder_set_member_name(b, member);
  if(!dir[0])
  {
    json_builder_add_null_value(b);
    return;
  }
  gint64 lut_hash = 0;
  GPtrArray *listed = sf_fetch_list_packs();
  for(guint k = 0; k < listed->len; k++)
  {
    const sf_fetch_pack_t *fp = g_ptr_array_index(listed, k);
    if(!g_strcmp0(fp->dir, dir)) lut_hash = fp->lut_hash;
  }
  g_ptr_array_unref(listed);
  json_builder_begin_object(b);
  engine_add_string(b, "dir", dir);
  json_builder_set_member_name(b, "pack_hash");
  json_builder_add_int_value(b, sf_fetch_peek_pack_hash(dir));
  json_builder_set_member_name(b, "lut_hash");
  json_builder_add_int_value(b, lut_hash);
  if(stocks) _sf_profile_names(b, "stocks", dir);
  json_builder_end_object(b);
}

static void _sf_pack_entry(JsonBuilder *b, const char *id, const char *dir, const gboolean added,
                           const gboolean extra, const char *current)
{
  json_builder_begin_object(b);
  engine_add_string(b, "id", id);
  engine_add_string(b, "dir", dir);
  engine_add_bool(b, "added", added);
  engine_add_bool(b, "extra", extra);
  engine_add_bool(b, "current", !g_strcmp0(dir, current));
  _sf_profile_names(b, "stocks", dir);
  json_builder_end_object(b);
}

// the installed packs, after choosing `use` when given: { folder, chosen,
// current: { dir, pack_hash, lut_hash } or null, packs: [{ id, dir, added,
// extra, current, stocks }] }. sf_fetch_list_packs()
// leaves out what no manifest published, so the folder is read here. `added`:
// Immage put it there; `extra`: not one of darktable's, as far as is known;
// `current`: new edits use it, and the two hashes bind an edit to it
gboolean film_spektra_packs(JsonObject *req, JsonBuilder *b, char **err)
{
  gchar *root = g_build_filename(g_get_user_data_dir(), "darktable", "spektrafilm", NULL);
  gchar *folder = g_build_filename(root, "packs", NULL);
  gboolean ok = TRUE;
  if(json_object_has_member(req, "use"))
  {
    const char *use = json_object_get_string_member_with_default(req, "use", NULL);
    char dir[1024];
    if(!use || (*use && (!_sf_pack_id(use)
        || !sf_fetch_pack_dir_for_pack_hash((uint32_t)g_ascii_strtoull(use, NULL, 16), dir, sizeof dir))))
    {
      *err = g_strdup("that film pack is not installed");
      ok = FALSE;
    }
    else
      film_use_pack(use);
  }
  if(ok)
  {
    char current[1024] = { 0 };
    gboolean exact = FALSE;
    if(!sf_fetch_resolve_pack_dir(0, current, sizeof current, &exact)) current[0] = 0;
    engine_add_string(b, "folder", folder);
    gchar *chosen = dt_conf_get_string(_SF_DEFAULT_PACK);
    engine_add_string(b, "chosen", chosen ? chosen : "");
    g_free(chosen);
    _sf_default_pack(b, "current", current, FALSE);
    GPtrArray *listed = sf_fetch_list_packs();
    json_builder_set_member_name(b, "packs");
    json_builder_begin_array(b);
    // one installed by hand, a level above the others
    for(guint k = 0; k < listed->len; k++)
    {
      const sf_fetch_pack_t *fp = g_ptr_array_index(listed, k);
      if(fp->hand_installed) _sf_pack_entry(b, "", fp->dir, FALSE, FALSE, current);
    }
    g_ptr_array_unref(listed);
    const gboolean known = dt_conf_key_exists(_SF_PUBLISHED);
    GDir *gd = g_dir_open(folder, 0, NULL);
    const char *name;
    while(gd && (name = g_dir_read_name(gd)))
    {
      if(!_sf_pack_id(name)) continue;
      gchar *dir = g_build_filename(folder, name, NULL);
      gchar *meta = g_build_filename(dir, "pack.json", NULL);
      gchar *mark = g_build_filename(dir, _SF_ADDED_MARK, NULL);
      if(g_file_test(meta, G_FILE_TEST_IS_REGULAR))
      {
        const gboolean added = g_file_test(mark, G_FILE_TEST_IS_REGULAR);
        const uint32_t hash = sf_fetch_peek_pack_hash(dir);
        // a pack that declares no identity is one of darktable's first ones
        const gboolean extra = added || (known && hash && !sf_fetch_pack_is_published(dir));
        _sf_pack_entry(b, name, dir, added, extra, current);
      }
      g_free(mark);
      g_free(meta);
      g_free(dir);
    }
    if(gd) g_dir_close(gd);
    json_builder_end_array(b);
  }
  g_free(folder);
  g_free(root);
  return ok;
}

void film_spektra_stamp(dt_iop_module_t *mod)
{
  if(strcmp(mod->op, "spektrafilm") || !mod->so->module) return;
  void (*stamp)(dt_iop_module_t *) = NULL;
  if(g_module_symbol(mod->so->module, "immage_spektra_stamp", (gpointer *)&stamp))
    stamp(mod);
}

// the installed spektrafilm data pack that renders the current edit, and
// its films and papers, read as the module reads them (spektrafilm.c,
// _scan_profiles()): { pack: { dir, lut_id, lut_hash, hand_installed } or
// null, stocks: [{ hash, stock, name, printing, positive, bw,
// target_print, dev_times }] in the module's order }
void film_spektra_stocks(JsonBuilder *b)
{
  _sf_follow_pack();
  char dir[1024];
  gboolean exact = FALSE;
  dt_iop_module_t *mod = _s.open ? dt_iop_get_module_by_op_priority(_s.dev.iop, "spektrafilm", 0) : NULL;
  gboolean (*edit_pack)(dt_iop_module_t *, char *, size_t) = NULL;
  const gboolean have_resolver = mod && mod->so->module
    && g_module_symbol(mod->so->module, "immage_spektra_edit_pack", (gpointer *)&edit_pack);
  const gboolean found = have_resolver ? edit_pack(mod, dir, sizeof dir)
    : sf_fetch_resolve_pack_dir(0, dir, sizeof dir, &exact);
  gboolean (*presets_published)(void) = NULL;
  if(mod && mod->so->module
     && g_module_symbol(mod->so->module, "immage_spektra_presets_published", (gpointer *)&presets_published))
  {
    const gboolean shipped = presets_published();
    engine_add_bool(b, "shipped_presets", shipped);
    // darktable offers its looks only on a published pack, as another may
    // lack their films. with its stocks named, the page offers those it can
    char def[1024] = { 0 };
    gboolean def_exact = FALSE;
    if(!sf_fetch_resolve_pack_dir(0, def, sizeof def, &def_exact)) def[0] = 0;
    _sf_default_pack(b, "default_pack", def, !shipped);
  }
  json_builder_set_member_name(b, "pack");
  GList *list = NULL;
  if(!found)
    json_builder_add_null_value(b);
  else
  {
    json_builder_begin_object(b);
    engine_add_string(b, "dir", dir);
    GPtrArray *packs = sf_fetch_list_packs();
    for(guint k = 0; k < packs->len; k++)
    {
      const sf_fetch_pack_t *fp = g_ptr_array_index(packs, k);
      if(g_strcmp0(fp->dir, dir)) continue;
      engine_add_string(b, "lut_id", fp->lut_id);
      json_builder_set_member_name(b, "lut_hash");
      json_builder_add_int_value(b, fp->lut_hash);
      json_builder_set_member_name(b, "hand_installed");
      json_builder_add_boolean_value(b, fp->hand_installed);
      break;
    }
    g_ptr_array_unref(packs);
    json_builder_end_object(b);

    gchar *profdir = g_build_filename(dir, "profiles", NULL);
    GDir *gd = g_dir_open(profdir, 0, NULL);
    const char *fn;
    while(gd && (fn = g_dir_read_name(gd)))
    {
      if(!g_str_has_suffix(fn, ".json")) continue;
      gchar *path = g_build_filename(profdir, fn, NULL);
      char *perr = NULL;
      sf_profile_t *prof = sf_profile_load(path, 0.5f, &perr);
      g_free(path);
      if(!prof)
      {
        free(perr);
        continue;
      }
      _sf_stock_t *e = g_malloc0(sizeof(_sf_stock_t));
      g_strlcpy(e->stock, sf_profile_stock(prof) ? sf_profile_stock(prof) : fn, sizeof e->stock);
      char *dot = strstr(e->stock, ".json");
      if(dot) *dot = 0;
      g_strlcpy(e->name, sf_profile_name(prof) ? sf_profile_name(prof) : e->stock, sizeof e->name);
      _sf_shorten(e->name);
      e->printing = !g_strcmp0(sf_profile_stage(prof), "printing");
      e->positive = !g_strcmp0(sf_profile_type(prof), "positive");
      e->bw = !g_strcmp0(sf_profile_channel_model(prof), "bw");
      if(sf_profile_target_print(prof)) g_strlcpy(e->target_print, sf_profile_target_print(prof), sizeof e->target_print);
      e->n_dev = sf_profile_dev_times(prof, e->dev_times, SF_MAX_DEV_TIMES);
      e->hash = _sf_name_hash(e->stock);
      sf_profile_free(prof);
      list = g_list_prepend(list, e);
    }
    if(gd) g_dir_close(gd);
    g_free(profdir);
    list = g_list_sort(list, _sf_stock_cmp);
  }
  json_builder_set_member_name(b, "stocks");
  json_builder_begin_array(b);
  for(GList *l = list; l; l = g_list_next(l))
  {
    const _sf_stock_t *e = l->data;
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "hash");
    json_builder_add_int_value(b, e->hash);
    engine_add_string(b, "stock", e->stock);
    engine_add_string(b, "name", e->name);
    json_builder_set_member_name(b, "printing");
    json_builder_add_boolean_value(b, e->printing);
    json_builder_set_member_name(b, "positive");
    json_builder_add_boolean_value(b, e->positive);
    json_builder_set_member_name(b, "bw");
    json_builder_add_boolean_value(b, e->bw);
    engine_add_string(b, "target_print", e->target_print);
    json_builder_set_member_name(b, "dev_times");
    json_builder_begin_array(b);
    for(int k = 0; k < e->n_dev; k++) json_builder_add_double_value(b, e->dev_times[k]);
    json_builder_end_array(b);
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  g_list_free_full(list, g_free);
}

// Upstream keeps the last checked pack in memory after installing it.
static uint32_t _sf_available_update(void)
{
  const uint32_t available = sf_fetch_available_pack();
  char installed[1024];
  return available && !sf_fetch_pack_dir_for_pack_hash(available, installed, sizeof installed)
    ? available : 0;
}

// Drive upstream's asynchronous check or download and report its status.
gboolean film_spektra_fetch(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *action = json_object_get_string_member_with_default(req, "action", "status");
  if(!g_strcmp0(action, "check"))
    engine_add_bool(b, "started", sf_fetch_check_start());
  else if(!g_strcmp0(action, "update"))
  {
    const uint32_t available = _sf_available_update();
    engine_add_bool(b, "started", available && sf_fetch_start(0u, available));
  }
  else if(!g_strcmp0(action, "start"))
  {
    json_builder_set_member_name(b, "started");
    json_builder_add_boolean_value(b, sf_fetch_start(0u, 0u));
  }
  else if(!g_strcmp0(action, "cancel"))
    sf_fetch_cancel();
  else if(g_strcmp0(action, "status"))
  {
    *err = g_strdup_printf("unknown spektra_fetch action '%s'", action);
    return FALSE;
  }
  char msg[256] = { 0 };
  double progress = -1.0;
  const sf_fetch_state_t state = sf_fetch_status(msg, sizeof msg, &progress);
  static const char *names[] = { "idle", "running", "done", "failed" };
  engine_add_string(b, "state", state <= SF_FETCH_FAILED ? names[state] : "idle");
  engine_add_string(b, "message", msg);
  json_builder_set_member_name(b, "progress");
  json_builder_add_double_value(b, progress);
  if(state != SF_FETCH_RUNNING && _sf_available_update())
  {
    char version[32];
    sf_fetch_available_version(version, sizeof version);
    engine_add_string(b, "available_version", version);
  }
  if(state == SF_FETCH_DONE) _sf_follow_pack();
  return TRUE;
}
