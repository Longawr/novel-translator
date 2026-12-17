from typing import Protocol, cast

from opencc import OpenCC  # pyright: ignore[reportMissingTypeStubs]


class OpenCCConverter(Protocol):
    def convert(self, text: str) -> str:
        ...


t2s_converter = cast(OpenCCConverter, OpenCC("t2s"))
