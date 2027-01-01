# The GGUF converter in this folder

`gguf-converter.zip` is llama.cpp's own model converter (`conversion/` and `gguf-py/gguf/`, MIT, license inside),
unchanged, from commit `1eaa3059aaa0c7d61c950bf6a35657cec2582816` (2027-01-01). `gguf_convert.py` runs it.
It is carried in the app, not downloaded, so that every PC gets the version that was tested.

The app downloads the rest on the user's request, about 180 MB, and checks every file against a SHA256:

- Python 3.12.10 for x64 from NuGet (published by the Python Software Foundation). Also on Snapdragon, where
  Windows runs it in x64 emulation: one setup for all PCs.
- The packages in `gguf-requirements.txt` from PyPI.

transformers is 5.x although llama.cpp asks for 4.57.6: models saved by transformers 5 cannot be read with 4.x.
On the 2027-01-02 check both gave the same file, byte for byte, for every model that 4.57.6 could read.

## Taking a newer one

A model type that appeared after this commit needs a newer converter.

1. `python scripts/pack_gguf_converter.py <llama.cpp checkout>` and change the commit above.
2. If the packages change, edit the versions below and run
   `uv pip compile reqs.in --python-platform x86_64-pc-windows-msvc --python-version 3.12 --generate-hashes --no-annotate --no-header`.
   `reqs.in`: torch==2.11.0, numpy==2.2.6, sentencepiece==0.2.3, transformers==5.27.1, protobuf>=7.36.1,<8, pyyaml, requests, tqdm.
3. Convert a small model and chat with it. Try one with pictures, and one saved by the newest transformers.
