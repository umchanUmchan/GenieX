"""Run with `python -m unittest` in this folder. Needs no packages: transformers is a stand-in."""
import sys
import types
import unittest

import gguf_convert as g


class GgufConvertTest(unittest.TestCase):
    def test_model_code_stays_off_whatever_the_converter_asks(self):
        seen = []

        class AutoTokenizer:
            @classmethod
            def from_pretrained(cls, *args, **kwargs):
                seen.append(kwargs)

        fake = types.SimpleNamespace(AutoTokenizer=AutoTokenizer)
        sys.modules["transformers"] = fake
        try:
            g.never_run_model_code()
            fake.AutoTokenizer.from_pretrained("folder", trust_remote_code=True)
        finally:
            del sys.modules["transformers"]
        self.assertEqual(seen, [{"trust_remote_code": False}])

    def test_reasons(self):
        cases = {
            "own-code": ValueError("Please pass the argument `trust_remote_code=True` to allow custom code"),
            "tokenizer": NotImplementedError("BPE pre-tokenizer was not recognized - update get_vocab_base_pre()"),
            "disk": OSError(28, "No space left on device"),
            "vc-runtime": OSError("[WinError 126] The specified module could not be found"),
            "memory": RuntimeError("DefaultCPUAllocator: not enough memory: you tried to allocate"),
            "arch": g.Refused("arch", "X"),
            "failed": KeyError("x"),
        }
        for code, error in cases.items():
            self.assertEqual(g.explain(error)["error"], code)


if __name__ == "__main__":
    unittest.main()
