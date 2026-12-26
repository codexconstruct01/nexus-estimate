"""Reads single text lines with the PP-OCR recognition models, on the GPU (DirectML) or the CPU.

NEXUS_OCR_DEVICE picks the device: "gpu" or "cpu". Without it the default below is used.
"""
import os
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

MODELS = Path(__file__).with_name("models")
H = 48
BUCKETS = (160, 320, 640, 1024, 1600)
BATCH = 8
# Characters that occur on US construction drawings. Everything else the models know (they cover 50+ languages) is
# ignored, so a smudge can never turn into a Chinese character.
ALLOWED = set(
    "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    " !\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~°±×÷Ø⌀²³½¼¾⅛⅜⅝⅞–—‘’“”•·®™©µ"
)


DEFAULT_DEVICE = "gpu"


class LineReader:
    def __init__(self, name: str, device: str | None = None):
        self.name = name
        self.lock = threading.Lock()
        so = ort.SessionOptions()
        so.intra_op_num_threads = max(2, (os.cpu_count() or 4) - 2)
        so.inter_op_num_threads = 1
        so.add_session_config_entry("session.intra_op.allow_spinning", "0")
        device = device or os.environ.get("NEXUS_OCR_DEVICE", DEFAULT_DEVICE)
        gpu = device != "cpu" and "DmlExecutionProvider" in ort.get_available_providers()
        if gpu:
            so.enable_mem_pattern = False
            so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        prov = ["DmlExecutionProvider", "CPUExecutionProvider"] if gpu else ["CPUExecutionProvider"]
        self.session = ort.InferenceSession(str(MODELS / f"{name}.onnx"), so, providers=prov)
        self.on_gpu = self.session.get_providers()[0] == "DmlExecutionProvider"
        chars = self.session.get_modelmeta().custom_metadata_map["character"].splitlines()
        self.chars = ["", *chars, " "]  # index 0 is the CTC blank
        self.keep = np.array([i for i, c in enumerate(self.chars) if i == 0 or c in ALLOWED])
        self.input = self.session.get_inputs()[0].name
        self.busy = 0.0

    @staticmethod
    def _prepare(img: np.ndarray) -> np.ndarray:
        h, w = img.shape[:2]
        w2 = min(BUCKETS[-1], max(8, round(w * H / h)))
        return cv2.resize(img, (w2, H), interpolation=cv2.INTER_AREA if h > H else cv2.INTER_CUBIC)

    def read(self, images: list[np.ndarray]) -> list[tuple[str, float]]:
        """Text and confidence (0-1, the weakest character) of each grey line image."""
        out: list[tuple[str, float]] = [("", 0.0)] * len(images)
        ready = [self._prepare(i) for i in images]
        groups: dict[int, list[int]] = {}
        for i, im in enumerate(ready):
            groups.setdefault(next(b for b in BUCKETS if im.shape[1] <= b), []).append(i)
        for width, idx in groups.items():
            for k in range(0, len(idx), BATCH):
                part = idx[k : k + BATCH]
                # The batch size stays fixed: DirectML recompiles the model for every new shape.
                x = np.zeros((BATCH, 3, H, width), np.float32)
                for j, i in enumerate(part):
                    im = ready[i]
                    x[j, :, :, : im.shape[1]] = (im.astype(np.float32) / 255.0 - 0.5) / 0.5
                with self.lock:
                    t = time.perf_counter()
                    y = self.session.run(None, {self.input: x})[0]
                    self.busy += time.perf_counter() - t
                for j, i in enumerate(part):
                    out[i] = self._decode(y[j], ready[i].shape[1] / width)
        return out

    def _decode(self, y: np.ndarray, used: float) -> tuple[str, float]:
        steps = min(len(y), int(np.ceil(len(y) * used)) + 1)
        sub = y[:steps, self.keep]
        best = sub.argmax(1)
        prob = sub.max(1)
        text, conf, prev = [], [], 0
        for b, p in zip(best, prob):
            if b and b != prev:
                text.append(self.chars[self.keep[b]])
                conf.append(float(p))
            prev = b
        return "".join(text).strip(), (min(conf) if conf else 0.0)
