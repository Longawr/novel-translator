import asyncio
import io
import socket
import unittest
import urllib.error
from collections.abc import Iterator
from email.message import Message
from unittest.mock import patch

from curl_cffi import CurlOpt
from curl_cffi.requests import exceptions as cffi_exceptions

from app.core.url_importer import (
    FetchedUrlResource,
    UrlImportError,
    decode_html_bytes,
    extract_chapters_from_html,
    fetch_and_parse_url,
    parse_fetched_resource,
    validate_public_url,
)


class UrlValidationTests(unittest.TestCase):
    def test_rejects_non_http_schemes_and_localhost(self) -> None:
        for bad_url in ("file:///etc/passwd", "ftp://example.com/ch1.txt", "http://localhost/ch1"):
            with self.subTest(url=bad_url), self.assertRaises(UrlImportError):
                validate_public_url(bad_url)

    def test_rejects_private_resolved_ip(self) -> None:
        fake_addr = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 80))]
        with (
            patch("app.core.url_importer.socket.getaddrinfo", return_value=fake_addr),
            self.assertRaises(UrlImportError),
        ):
            validate_public_url("https://example.com/ch1.html")

    def test_accepts_public_resolved_ip(self) -> None:
        fake_addr = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
        with patch("app.core.url_importer.socket.getaddrinfo", return_value=fake_addr):
            result = validate_public_url("https://example.com/ch1.html")
        self.assertEqual(result, "https://example.com/ch1.html")

    def test_reports_actionable_error_on_http_403(self) -> None:
        fake_addr = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
        http_err = urllib.error.HTTPError(
            url="https://example.com/ch1.html",
            code=403,
            msg="Forbidden",
            hdrs=Message(),
            fp=io.BytesIO(b""),
        )
        with (
            patch("app.core.url_importer.importlib.util.find_spec", return_value=None),
            patch("app.core.url_importer.socket.getaddrinfo", return_value=fake_addr),
            patch("urllib.request.OpenerDirector.open", side_effect=http_err),
            self.assertRaises(UrlImportError) as ctx,
        ):
            asyncio.run(fetch_and_parse_url("https://example.com/ch1.html"))
        self.assertIn("HTTP 403", str(ctx.exception))
        self.assertIn("Dán nội dung", str(ctx.exception))

    def test_cffi_pins_resolved_ip_and_wraps_stream_request_exception(self) -> None:
        fake_addr = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
        seen_resolve_opts: list[object] = []

        class _FakeResponse:
            def __init__(self, status_code: int, body_chunks: list[bytes], *, raise_stream: bool = False) -> None:
                self.status_code = status_code
                self.headers: dict[str, str] = {"Content-Type": "text/html; charset=utf-8"}
                self.url = "https://example.com/ch1.html"
                self._chunks = body_chunks
                self._raise_stream = raise_stream
                self.closed = False

            def iter_content(self) -> Iterator[bytes]:
                yield from self._chunks
                if self._raise_stream:
                    raise cffi_exceptions.RequestException("corrupt stream")

            def close(self) -> None:
                self.closed = True

        class _FakeSession:
            def __init__(self, resp: _FakeResponse) -> None:
                self._resp = resp
                self.curl_options: dict[CurlOpt, object] = {}

            def __enter__(self) -> "_FakeSession":
                return self

            def __exit__(self, *_args: object) -> None:
                return None

            def get(self, *_args: object, **_kwargs: object) -> _FakeResponse:
                seen_resolve_opts.append(self.curl_options.get(CurlOpt.RESOLVE))
                return self._resp

        stream_err_resp = _FakeResponse(200, [b"<html>"], raise_stream=True)
        with (
            patch("app.core.url_importer.socket.getaddrinfo", return_value=fake_addr),
            patch("curl_cffi.requests.Session", return_value=_FakeSession(stream_err_resp)),
            self.assertRaises(UrlImportError) as ctx,
        ):
            asyncio.run(fetch_and_parse_url("https://example.com/ch1.html"))

        self.assertIn("Lỗi đọc dữ liệu", str(ctx.exception))
        self.assertTrue(stream_err_resp.closed)
        self.assertEqual(seen_resolve_opts, [["example.com:443:93.184.216.34"]])

    def test_cffi_reports_cloudflare_challenge_after_fingerprint_retries(self) -> None:
        fake_addr = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]

        class _ChallengeResponse:
            status_code = 403
            headers: dict[str, str] = {"Cf-Mitigated": "challenge"}
            url = "https://example.com/ch1.html"

            def iter_content(self) -> Iterator[bytes]:
                yield b"<title>Just a moment...</title>challenges.cloudflare.com"

            def close(self) -> None:
                return None

        class _FakeSession:
            def __init__(self) -> None:
                self.curl_options: dict[CurlOpt, object] = {}

            def __enter__(self) -> "_FakeSession":
                return self

            def __exit__(self, *_args: object) -> None:
                return None

            def get(self, *_args: object, **_kwargs: object) -> _ChallengeResponse:
                return _ChallengeResponse()

        with (
            patch("app.core.url_importer.socket.getaddrinfo", return_value=fake_addr),
            patch("curl_cffi.requests.Session", side_effect=_FakeSession),
            self.assertRaises(UrlImportError) as ctx,
        ):
            asyncio.run(fetch_and_parse_url("https://example.com/ch1.html"))

        self.assertIn("Cloudflare", str(ctx.exception))


class HtmlEncodingAndExtractionTests(unittest.TestCase):
    def test_decodes_gbk_meta_charset(self) -> None:
        html_str = (
            '<html><head><meta charset="gbk"><title>第一章 初遇</title></head>'
            "<body><div id='content'>风起云涌，少年踏入山门。</div></body></html>"
        )
        decoded = decode_html_bytes(html_str.encode("gbk"))
        self.assertIn("第一章 初遇", decoded)
        self.assertIn("少年踏入山门", decoded)

    def test_extracts_chapter_from_novel_container_and_strips_nav(self) -> None:
        html = """
        <html>
          <head><title>第一章 初入宗门 - 某小说网</title></head>
          <body>
            <nav><a href="/0.html">上一章</a><a href="/2.html">下一章</a></nav>
            <header><h1>第一章 初入宗门</h1></header>
            <div id="content">
              <p>第一章 初入宗门</p>
              <p>清晨的山雾渐渐散去，林风站在青石阶前。</p>
              <p>他深吸一口气，迈步走入外门大殿之中。</p>
              <p>上一章 | 返回目录 | 下一章</p>
            </div>
            <footer><p>请收藏本站，最新章节每日更新</p></footer>
          </body>
        </html>
        """
        chapters = extract_chapters_from_html(
            html_text=html,
            source_url="https://example.com/1.html",
            convert_t2s=False,
        )
        self.assertEqual(len(chapters), 1)
        ch = chapters[0]
        self.assertEqual(ch.title_raw, "第一章 初入宗门")
        self.assertEqual(ch.chapter_type, "main")
        self.assertEqual(ch.display_label, "1")
        self.assertIn("林风站在青石阶前", ch.content_raw)
        self.assertNotIn("上一章", ch.content_raw)
        self.assertNotIn("请收藏本站", ch.content_raw)

    def test_respects_custom_content_selector(self) -> None:
        html = """
        <html>
          <body>
            <h1>第二章 试炼</h1>
            <div class="sidebar">这里是侧边栏广告推荐内容，长度也很长用来干扰自动识别。</div>
            <div class="my-reader-box">
              <p>长老挥袖一摆，广场上的阵法瞬间亮起金色光芒。</p>
              <p>众弟子纷纷屏息凝神，等待测试结果。</p>
            </div>
          </body>
        </html>
        """
        chapters = extract_chapters_from_html(
            html_text=html,
            source_url="https://example.com/2.html",
            convert_t2s=False,
            content_selector=".my-reader-box",
        )
        self.assertEqual(len(chapters), 1)
        self.assertEqual(chapters[0].title_raw, "第二章 试炼")
        self.assertIn("金色光芒", chapters[0].content_raw)
        self.assertNotIn("侧边栏", chapters[0].content_raw)

    def test_parses_plain_text_url_resource(self) -> None:
        txt_bytes = (
            "第一章 开始\n第一段正文内容足够长，用来测试纯文本链接解析功能。\n\n"
            "第二章 继续\n第二段正文内容同样足够长，确保正确拆分成两章。\n"
        ).encode()
        resource = FetchedUrlResource(
            final_url="https://example.com/novel.txt",
            content_type="text/plain",
            charset="utf-8",
            raw_bytes=txt_bytes,
        )
        chapters = parse_fetched_resource(resource, convert_t2s=False)
        self.assertEqual(len(chapters), 2)
        self.assertEqual(chapters[0].title_raw, "第一章 开始")
        self.assertEqual(chapters[1].title_raw, "第二章 继续")


if __name__ == "__main__":
    unittest.main()
