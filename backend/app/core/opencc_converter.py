from typing import Protocol

from opencc import OpenCC  # pyright: ignore[reportMissingTypeStubs]


class OpenCCConverter(Protocol):
    def convert(self, string: object) -> str:
        ...


t2s_converter: OpenCCConverter = OpenCC("t2s")
tw2s_converter: OpenCCConverter = OpenCC("tw2s")
