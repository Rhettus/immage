// SPDX-License-Identifier: GPL-3.0-or-later
// drives engine/recipe.cc for verify/enhance-recipe.py:
//   immage-recipe-check read FILE        prints the status, then the recipe
//   immage-recipe-check write FILE JSON  writes the JSON file's object

#include <cstdio>
#include <cstring>

#include "common/darktable.h"
#include "common/exif.h"
#include "recipe.h"

static const char *const names[] = { "ok", "none", "malformed", "too-large", "newer", "io-error" };

int main(int argc, char **argv)
{
  const bool write = argc == 4 && !strcmp(argv[1], "write");
  if(!write && !(argc == 3 && !strcmp(argv[1], "read"))) return 2;
  dt_pthread_mutex_init(&darktable.exiv2_threadsafe);
  dt_exif_init(); // Xmp.darktable.*, as in the engine
  char *err = NULL;
  JsonObject *recipe = NULL;
  recipe_status_t status;
  if(write)
  {
    // parsed here without recipe.cc's checks, which recipe_write() must make
    g_autoptr(JsonParser) parser = json_parser_new();
    if(!json_parser_load_from_file(parser, argv[3], NULL)) return 2;
    status = recipe_write(argv[2], json_node_get_object(json_parser_get_root(parser)), &err);
  }
  else
    status = recipe_read(argv[2], &recipe, &err);
  printf("%s\n", names[status]);
  if(recipe)
  {
    g_autoptr(JsonNode) node = json_node_new(JSON_NODE_OBJECT);
    json_node_take_object(node, recipe);
    g_autofree char *json = json_to_string(node, FALSE);
    printf("%s\n", json);
  }
  if(err) fprintf(stderr, "%s\n", err);
  g_free(err);
  return 0;
}
