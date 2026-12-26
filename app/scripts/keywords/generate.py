#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""Encode words.tsv with the CLIP text model the app pins, for keyword suggestions.

Needs numpy, onnxruntime and tokenizers 0.23.x, and the model as Smart search
installed it:

    python3 app/scripts/keywords/generate.py <models>/clip-models/<revision>

Writes app/src-tauri/data/keyword_words.tsv (revision, ids, labels and
general words) and
keyword_vectors.f32 (little-endian, 512 per word, unit length).
"""
import re
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

HERE = Path(__file__).resolve().parent
TAURI = HERE.parents[1] / "src-tauri"


def words():
    lines = (HERE / "words.tsv").read_text(encoding="utf-8").splitlines()
    rows = [line.split("\t") for line in lines if line and not line.startswith("#")]
    return [row if len(row) == 4 else [*row, ""] for row in rows]


def main():
    model = Path(sys.argv[1])
    source = (TAURI / "src/clip_models.rs").read_text(encoding="utf-8")
    revision = re.search(r'const REVISION: &str = "([0-9a-f]+)"', source).group(1)
    if model.name != revision:
        sys.exit(f"the model folder must be the pinned revision {revision}")
    tokenizer = Tokenizer.from_file(str(model / "tokenizer.json"))
    tokenizer.no_padding()
    tokenizer.no_truncation()
    session = ort.InferenceSession(str(model / "onnx/text_model.onnx"))
    inputs = [i.name for i in session.get_inputs()]
    rows, vectors = words(), []
    for _, _, prompt, _ in rows:
        ids = tokenizer.encode(prompt).ids
        feed = {"input_ids": np.array([ids], np.int64)}
        if "attention_mask" in inputs:
            feed["attention_mask"] = np.ones((1, len(ids)), np.int64)
        v = session.run(["text_embeds"], feed)[0][0].astype(np.float32)
        vectors.append(v / np.linalg.norm(v))
    data = TAURI / "data"
    (data / "keyword_vectors.f32").write_bytes(np.array(vectors, dtype="<f4").tobytes())
    (data / "keyword_words.tsv").write_text(
        f"# revision {revision}\n" + "".join(f"{i}\t{label}\t{family}\n" for i, label, _, family in rows), encoding="utf-8")
    print(len(rows), "words")


if __name__ == "__main__":
    main()
