#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""Encode the prompts that tell a photo of people from one of other things (faces_doubt.rs).

Needs numpy, onnxruntime and tokenizers 0.23.x, and the model as Smart search
installed it:

    python3 app/scripts/faces/person_prompts.py <models>/clip/<revision>

Writes app/src-tauri/data/face_prompts.f32 (little-endian, 512 per prompt, unit
length). The order matters: faces_doubt.rs takes the first PEOPLE rows as people.
"""
import re
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

TAURI = Path(__file__).resolve().parents[2] / "src-tauri"

PEOPLE = [
    "a photo of a person",
    "a photo of people",
    "a portrait of a person",
    "a photo of a face",
    "a photo of a crowd",
    "a photo of a man",
    "a photo of a woman",
    "a photo of a child",
]
OTHERS = [
    "a photo of an animal",
    "a photo of a landscape",
    "a photo of food",
    "a photo of a building",
    "a photo of an object",
    "a photo of a room",
    "a photo of a vehicle",
    "a photo of a flower",
    "a photo of a street",
    "a photo with no people",
]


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
    vectors = []
    for prompt in PEOPLE + OTHERS:
        ids = tokenizer.encode(prompt).ids
        feed = {"input_ids": np.array([ids], np.int64)}
        if "attention_mask" in inputs:
            feed["attention_mask"] = np.ones((1, len(ids)), np.int64)
        v = session.run(["text_embeds"], feed)[0][0].astype(np.float32)
        vectors.append(v / np.linalg.norm(v))
    (TAURI / "data/face_prompts.f32").write_bytes(np.array(vectors, dtype="<f4").tobytes())
    print(len(vectors), "prompts")


if __name__ == "__main__":
    main()
