from __future__ import annotations

import asyncio
import importlib.util
import ipaddress
import re
import socket
import urllib.error
import urllib.request
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from http.client import HTTPMessage
from pathlib import Path
from typing import TYPE_CHECKING, Optional
from urllib.parse import urljoin, urlparse

if TYPE_CHECKING:
    from curl_cffi import requests as cffi_requests_types

from bs4 import BeautifulSoup, Tag

from app.core.cleaner import (
    AD_LINE_PATTERNS,
    ParsedChapter,
    classify_chapter_title,
    compute_content_hash,
    decode_text_bytes,
    normalize_chinese,
    parse_epub_bytes,
    split_chapters,
)
from app.core.opencc_converter import t2s_converter as _t2s
from app.core.shuba69_parser import extract_chapter_ref, parse_chapter_html

MAX_URL_BYTES = 15 * 1024 * 1024
MAX_REDIRECTS = 5
REQUEST_TIMEOUT_SECONDS = 20

_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

# Fingerprint curl_cffi đã qua Cloudflare trong tiến trình này; thử đầu
# tiên ở các lần fetch sau để khỏi phí request fail cho từng chương.
_working_impersonate: str | None = None
_IMPERSONATE_CANDIDATES = ("chrome", "chrome124", "chrome120")

_META_CHARSET_RE = re.compile(r"""charset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)""", re.IGNORECASE)
_TITLE_SITE_SPLIT_RE = re.compile(r"\s+(?:[-_|–—]|::)\s+")
_NAV_BOILERPLATE_RE = re.compile(
    r"^(?:"
    r"上一[章页节篇]|下一[章页节篇]|返回目录|章节目录|加入书签|投推荐票|书签|目录|首页"
    r"|Previous(?:\s+Chapter)?|Next(?:\s+Chapter)?|Table\s+of\s+Contents|Index"
    r"|Chương\s+trước|Chương\s+sau|Mục\s+lục"
    r")(?:\s*[|｜/·]\s*.*)?$",
    re.IGNORECASE,
)

_TITLE_SELECTORS = (
    "h1",
    ".chapter-title",
    ".bookname h1",
    "#chapter-title",
    ".read-title",
    ".txtnav h1",
    ".title h1",
    "h2",
)

_CONTENT_SELECTORS = (
    "#content",
    "#chaptercontent",
    "#nr1",
    "#nr",
    "#TextContent",
    "#booktxt",
    ".chapter-content",
    ".read-content",
    ".txtnav",
    ".showtxt",
    ".content",
    "[itemprop='articleBody']",
    "article",
    "main",
)

_PRE_TITLE_NOISE_TAGS = (
    "script",
    "style",
    "noscript",
    "iframe",
    "svg",
    "form",
    "button",
    "nav",
    "footer",
    "aside",
    "template",
)


class UrlImportError(ValueError):
    """Raised when a URL cannot be validated, fetched, or parsed into chapter content."""


@dataclass(frozen=True)
class FetchedUrlResource:
    final_url: str
    content_type: str
    charset: Optional[str]
    raw_bytes: bytes


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: object,
        code: int,
        msg: str,
        headers: HTTPMessage,
        newurl: str,
    ) -> Optional[urllib.request.Request]:
        return None


def _is_ip_literal(hostname: str) -> bool:
    try:
        ipaddress.ip_address(hostname)
        return True
    except ValueError:
        return False


def _validate_and_resolve_public_url(raw_url: str) -> tuple[str, str, int, str]:
    """Validate an http(s) URL, block non-public targets, and return (url, host, port, ip)."""
    candidate = raw_url.strip()
    if not candidate:
        raise UrlImportError("URL không được để trống.")

    parsed = urlparse(candidate)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        raise UrlImportError(f"URL không hợp lệ (chỉ hỗ trợ http/https): {candidate}")

    hostname = parsed.hostname
    if not hostname:
        raise UrlImportError(f"URL thiếu tên miền: {candidate}")

    lower_host = hostname.lower()
    if lower_host in ("localhost", "localhost.localdomain") or lower_host.endswith(".local"):
        raise UrlImportError(f"Không cho phép truy cập địa chỉ nội bộ: {hostname}")

    port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
    try:
        addr_infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise UrlImportError(f"Không phân giải được tên miền {hostname}: {exc}") from exc

    if not addr_infos:
        raise UrlImportError(f"Không tìm thấy địa chỉ IP cho tên miền {hostname}.")

    validated_ips: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    for info in addr_infos:
        ip_str = str(info[4][0])
        try:
            ip_obj = ipaddress.ip_address(ip_str)
        except ValueError as exc:
            raise UrlImportError(f"Địa chỉ IP không hợp lệ ({ip_str}).") from exc
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_reserved
            or ip_obj.is_multicast
            or ip_obj.is_unspecified
        ):
            raise UrlImportError(f"Không cho phép truy cập địa chỉ mạng nội bộ/riêng tư: {ip_str}")
        validated_ips.append(ip_obj)

    preferred_ip = next(
        (ip for ip in validated_ips if isinstance(ip, ipaddress.IPv4Address)),
        validated_ips[0],
    )
    return parsed.geturl(), hostname, port, str(preferred_ip)


def validate_public_url(raw_url: str) -> str:
    """Validate an http(s) URL and block loopback/private/link-local targets (SSRF guard)."""
    normalized_url, _, _, _ = _validate_and_resolve_public_url(raw_url)
    return normalized_url


def _parse_content_type_header(raw_header: str) -> tuple[str, Optional[str]]:
    parts = [p.strip() for p in raw_header.split(";") if p.strip()]
    media_type = parts[0].lower() if parts else ""
    charset: Optional[str] = None
    for part in parts[1:]:
        if part.lower().startswith("charset="):
            value = part.split("=", 1)[1].strip().strip("\"'")
            if value:
                charset = value
                break
    return media_type, charset


class _RetryableFetchError(Exception):
    """Lỗi có thể hết khi đổi fingerprint: CF challenge, kết nối bị cắt."""

    def __init__(self, message: str, *, challenge: bool = False) -> None:
        super().__init__(message)
        self.challenge = challenge


def _is_cloudflare_challenge(
    headers: Mapping[str, str | None], body_prefix: bytes
) -> bool:
    mitigated = str(headers.get("Cf-Mitigated", "") or "")
    if "challenge" in mitigated.lower():
        return True
    head = body_prefix[:65536].lower()
    return b"just a moment" in head and b"challenges.cloudflare.com" in head


def _fetch_url_sync(url: str) -> FetchedUrlResource:
    global _working_impersonate
    if importlib.util.find_spec("curl_cffi") is None:
        return _fetch_url_sync_urllib(url)

    candidates = list(_IMPERSONATE_CANDIDATES)
    if _working_impersonate in candidates:
        candidates.remove(_working_impersonate)
        candidates.insert(0, _working_impersonate)

    last_error: _RetryableFetchError | None = None
    for impersonate in candidates:
        try:
            result = _fetch_url_sync_cffi(url, impersonate)
        except _RetryableFetchError as exc:
            last_error = exc
            continue
        _working_impersonate = impersonate
        return result

    if last_error is not None and last_error.challenge:
        raise UrlImportError(
            f"HTTP 403 khi tải {url}: Trang web chặn truy cập tự động "
            "(Cloudflare / chống bot / yêu cầu đăng nhập), đã thử giả lập "
            "Chrome mà vẫn bị challenge. Hãy mở trang trên trình duyệt "
            "rồi dùng tab 'Dán nội dung' hoặc tải file .txt/.epub."
        )
    raise UrlImportError(f"Không thể kết nối tới {url}: {last_error}")


def _iter_cffi_chunks(resp: cffi_requests_types.Response) -> Iterator[bytes]:
    # Isolates curl_cffi's unannotated Response.iter_content() generator.
    for chunk in resp.iter_content():  # pyright: ignore[reportUnknownMemberType]
        if chunk:
            yield chunk


def _fetch_url_sync_cffi(url: str, impersonate: str) -> FetchedUrlResource:
    # Import tại chỗ: Pylance thấy type thật của curl_cffi (có py.typed),
    # và thiếu package thì _fetch_url_sync đã rẽ sang urllib từ trước.
    from curl_cffi import CurlOpt
    from curl_cffi import requests as cffi_requests
    from curl_cffi.requests import exceptions as cffi_exceptions

    current_url, hostname, port, resolved_ip = _validate_and_resolve_public_url(url)

    for _ in range(MAX_REDIRECTS + 1):
        # Không set User-Agent: để curl_cffi tự khớp UA với fingerprint
        # đang giả lập, ghi đè _USER_AGENT vào sẽ lệch và dễ bị challenge lại.
        headers = {
            "Accept": "text/html,application/xhtml+xml,text/plain,application/epub+zip;q=0.9,*/*;q=0.8",
            "Accept-Language": "vi-VN,vi;q=0.9,zh-CN,zh;q=0.8,en;q=0.7",
        }
        parsed_current = urlparse(current_url)
        if (parsed_current.hostname or "").endswith("69shuba.com"):
            # Khớp đúng header của parser standalone đã qua Cloudflare:
            # Accept kiểu trình duyệt, Accept-Language zh, có Referer.
            # Header generic (vi-VN, Accept chứa epub, không Referer)
            # bị challenge cả 3 fingerprint khi tải trang chương.
            headers = {
                "Accept": (
                    "text/html,application/xhtml+xml,application/xml;q=0.9,"
                    "image/avif,image/webp,*/*;q=0.8"
                ),
                "Accept-Language": "zh-CN,zh;q=0.9",
                "Referer": "https://www.69shuba.com/",
            }

        with cffi_requests.Session() as session:
            if not _is_ip_literal(hostname):
                formatted_ip = f"[{resolved_ip}]" if ":" in resolved_ip else resolved_ip
                session.curl_options = {
                    CurlOpt.RESOLVE: [f"{hostname}:{port}:{formatted_ip}"]
                }
            try:
                resp = session.get(
                    current_url,
                    headers=headers,
                    impersonate=impersonate,
                    allow_redirects=False,  # tự follow để validate từng hop
                    stream=True,
                    timeout=REQUEST_TIMEOUT_SECONDS,
                )
            except cffi_exceptions.Timeout as exc:
                raise UrlImportError(
                    f"Hết thời gian chờ khi tải {current_url}"
                ) from exc
            except cffi_exceptions.ConnectionError as exc:
                # Cloudflare có khi cắt kết nối thẳng (curl 56) tuỳ fingerprint.
                raise _RetryableFetchError(str(exc)) from exc
            except cffi_exceptions.RequestException as exc:
                raise UrlImportError(
                    f"Không thể kết nối tới {current_url}: {exc}"
                ) from exc

            try:
                status_code = resp.status_code
                if 300 <= status_code < 400:
                    location = resp.headers.get("Location")
                    if not location:
                        raise UrlImportError(
                            f"Phản hồi chuyển hướng thiếu Location tại {current_url}"
                        )
                    current_url, hostname, port, resolved_ip = _validate_and_resolve_public_url(
                        urljoin(current_url, location)
                    )
                    continue

                if status_code == 403:
                    # Đọc chunk đầu để nhận diện challenge, không tải cả trang lỗi.
                    prefix = next(_iter_cffi_chunks(resp), b"")
                    if _is_cloudflare_challenge(resp.headers, prefix):
                        raise _RetryableFetchError(
                            "Cloudflare challenge", challenge=True
                        )
                    raise UrlImportError(
                        f"HTTP 403 khi tải {current_url}: Trang web chặn truy cập tự động "
                        "(Cloudflare / chống bot / yêu cầu đăng nhập). Hãy mở trang trên trình duyệt "
                        "rồi dùng tab 'Dán nội dung' hoặc tải file .txt/.epub."
                    )
                if status_code >= 400:
                    raise UrlImportError(
                        f"HTTP {status_code} khi tải {current_url}"
                    )

                media_type, charset = _parse_content_type_header(
                    str(resp.headers.get("Content-Type", ""))
                )
                chunks: list[bytes] = []
                total = 0
                for chunk in _iter_cffi_chunks(resp):
                    total += len(chunk)
                    if total > MAX_URL_BYTES:
                        raise UrlImportError(
                            f"Nội dung tại {current_url} vượt quá giới hạn "
                            f"{MAX_URL_BYTES // (1024 * 1024)} MB."
                        )
                    chunks.append(chunk)

                return FetchedUrlResource(
                    final_url=str(resp.url or current_url),
                    content_type=media_type,
                    charset=charset,
                    raw_bytes=b"".join(chunks),
                )
            except cffi_exceptions.Timeout as exc:
                raise UrlImportError(
                    f"Hết thời gian chờ khi tải {current_url}"
                ) from exc
            except cffi_exceptions.ConnectionError as exc:
                raise _RetryableFetchError(str(exc)) from exc
            except cffi_exceptions.RequestException as exc:
                raise UrlImportError(
                    f"Lỗi đọc dữ liệu từ {current_url}: {exc}"
                ) from exc
            finally:
                resp.close()

    raise UrlImportError(f"Quá nhiều lần chuyển hướng tại {url}")


def _fetch_url_sync_urllib(url: str) -> FetchedUrlResource:
    """Bản urllib gốc, dùng khi chưa cài curl_cffi."""
    opener = urllib.request.build_opener(_NoRedirectHandler())
    current_url = validate_public_url(url)

    for _ in range(MAX_REDIRECTS + 1):
        req = urllib.request.Request(
            current_url,
            headers={
                "User-Agent": _USER_AGENT,
                "Accept": "text/html,application/xhtml+xml,text/plain,application/epub+zip;q=0.9,*/*;q=0.8",
                "Accept-Language": "vi-VN,vi;q=0.9,zh-CN,zh;q=0.8,en;q=0.7",
            },
            method="GET",
        )
        try:
            with opener.open(req, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
                status_code = getattr(resp, "status", 200)
                if 300 <= status_code < 400:
                    location = resp.headers.get("Location")
                    if not location:
                        raise UrlImportError(f"Phản hồi chuyển hướng thiếu Location tại {current_url}")
                    current_url = validate_public_url(urljoin(current_url, location))
                    continue

                media_type, charset = _parse_content_type_header(
                    str(resp.headers.get("Content-Type", ""))
                )
                chunks: list[bytes] = []
                total = 0
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > MAX_URL_BYTES:
                        raise UrlImportError(
                            f"Nội dung tại {current_url} vượt quá giới hạn {MAX_URL_BYTES // (1024 * 1024)} MB."
                        )
                    chunks.append(chunk)

                return FetchedUrlResource(
                    final_url=str(resp.geturl() or current_url),
                    content_type=media_type,
                    charset=charset,
                    raw_bytes=b"".join(chunks),
                )
        except urllib.error.HTTPError as exc:
            if 300 <= exc.code < 400:
                location = exc.headers.get("Location") if exc.headers else None
                if location:
                    current_url = validate_public_url(urljoin(current_url, location))
                    continue
            if exc.code == 403:
                raise UrlImportError(
                    f"HTTP 403 khi tải {current_url}: Trang web chặn truy cập tự động "
                    "(Cloudflare / chống bot / yêu cầu đăng nhập). Hãy mở trang trên trình duyệt "
                    "rồi dùng tab 'Dán nội dung' hoặc tải file .txt/.epub."
                ) from exc
            raise UrlImportError(f"HTTP {exc.code} khi tải {current_url}") from exc
        except urllib.error.URLError as exc:
            raise UrlImportError(f"Không thể kết nối tới {current_url}: {exc.reason}") from exc
        except TimeoutError as exc:
            raise UrlImportError(f"Hết thời gian chờ khi tải {current_url}") from exc

    raise UrlImportError(f"Quá nhiều lần chuyển hướng tại {url}")


def _normalize_charset_name(charset: str) -> str:
    lowered = charset.strip().lower()
    if lowered in ("gb2312", "gbk", "x-gbk"):
        return "gb18030"
    if lowered in ("big5-hkscs",):
        return "big5"
    return lowered


def decode_html_bytes(raw_bytes: bytes, header_charset: Optional[str] = None) -> str:
    """Decode HTML bytes using HTTP charset, HTML meta charset, or Chinese/UTF-8 fallback."""
    candidates: list[str] = []
    if header_charset:
        candidates.append(_normalize_charset_name(header_charset))

    head_ascii = raw_bytes[:4096].decode("ascii", errors="ignore")
    meta_match = _META_CHARSET_RE.search(head_ascii)
    if meta_match:
        candidates.append(_normalize_charset_name(meta_match.group(1)))

    for encoding in candidates:
        if not encoding:
            continue
        try:
            return raw_bytes.decode(encoding)
        except (LookupError, UnicodeDecodeError):
            continue

    return decode_text_bytes(raw_bytes)


def _clean_page_title(raw_title: str) -> str:
    cleaned = re.sub(r"\s+", " ", raw_title).strip()
    if not cleaned:
        return ""
    parts = _TITLE_SITE_SPLIT_RE.split(cleaned)
    if len(parts) > 1 and len(parts[0].strip()) >= 2:
        return parts[0].strip()
    return cleaned


def _score_prose_container(tag: Tag) -> tuple[int, float, int]:
    total_text = len(tag.get_text(" ", strip=True))
    if total_text < 60:
        return (0, 0.0, 0)
    link_text = sum(len(a.get_text(" ", strip=True)) for a in tag.find_all("a"))
    prose_len = total_text - link_text * 2
    prose_ratio = (total_text - link_text) / max(1, total_text)
    paragraph_bonus = len(tag.find_all(["p", "br"])) * 15
    return (prose_len + paragraph_bonus, prose_ratio, total_text)


def _pick_content_container(soup: BeautifulSoup, content_selector: str = "") -> Tag:
    if content_selector.strip():
        matches = soup.select(content_selector.strip())
        if not matches:
            raise UrlImportError(f"Không tìm thấy phần tử khớp selector '{content_selector.strip()}'.")
        if len(matches) == 1:
            return matches[0]
        best = max(matches, key=lambda el: _score_prose_container(el)[0])
        return best

    for selector in _CONTENT_SELECTORS:
        for candidate in soup.select(selector):
            score, ratio, total_text = _score_prose_container(candidate)
            if score >= 120 and ratio >= 0.55 and total_text >= 80:
                return candidate

    root = soup.body if soup.body is not None else soup
    best_tag: Optional[Tag] = None
    best_score = 0
    for tag in root.find_all(["article", "main", "section", "div"]):
        score, ratio, total_text = _score_prose_container(tag)
        if ratio < 0.5 or total_text < 80:
            continue
        # Slightly prefer tighter containers when scores are nearly identical
        adjusted = score - (total_text // 20)
        if best_tag is None or adjusted > best_score:
            best_tag = tag
            best_score = adjusted

    if best_tag is not None:
        return best_tag
    return root


def _extract_container_lines(container: Tag) -> list[str]:
    for br in container.find_all("br"):
        br.replace_with("\n")

    lines: list[str] = []
    block_tags = container.find_all(["p", "div", "li", "blockquote", "h1", "h2", "h3", "h4"])
    leaf_blocks = [
        tag
        for tag in block_tags
        if not tag.find(["p", "div", "li", "blockquote", "h1", "h2", "h3", "h4"])
    ]
    if leaf_blocks:
        for block in leaf_blocks:
            block_text = block.get_text()
            for raw_ln in block_text.splitlines():
                stripped = raw_ln.strip()
                if stripped:
                    lines.append(stripped)
    else:
        for raw_ln in container.get_text("\n").splitlines():
            stripped = raw_ln.strip()
            if stripped:
                lines.append(stripped)

    return lines


def extract_chapters_from_html(
    html_text: str,
    source_url: str,
    convert_t2s: bool = True,
    custom_pattern: str = "",
    content_selector: str = "",
) -> list[ParsedChapter]:
    """Extract chapter title and clean body text from an HTML novel page."""
    shuba_ref = extract_chapter_ref(source_url) if not content_selector.strip() and not custom_pattern.strip() else None
    if shuba_ref is not None:
        book_id, chapter_id = shuba_ref
        parsed_shuba = parse_chapter_html(html_text, book_id, chapter_id)
        shuba_title = parsed_shuba["title"].strip() or f"Chương {chapter_id}"
        if convert_t2s:
            shuba_title = _t2s.convert(shuba_title)
        shuba_body = normalize_chinese(parsed_shuba["text"], convert_t2s=convert_t2s)
        if len(shuba_body.strip()) >= 20:
            ctype, dlabel = classify_chapter_title(shuba_title)
            return [
                ParsedChapter(
                    title_raw=shuba_title,
                    content_raw=shuba_body.strip(),
                    volume_title="",
                    chapter_type=ctype,
                    display_label=dlabel,
                    content_hash=compute_content_hash(shuba_body),
                )
            ]

    soup = BeautifulSoup(html_text, "html.parser")

    head_title = ""
    if soup.title:
        head_title = _clean_page_title(soup.title.get_text(" ", strip=True))

    for tag in soup.find_all(_PRE_TITLE_NOISE_TAGS):
        tag.decompose()

    heading_title = ""
    for selector in _TITLE_SELECTORS:
        found = soup.select_one(selector)
        if found:
            candidate_title = re.sub(r"\s+", " ", found.get_text(" ", strip=True)).strip()
            if 1 <= len(candidate_title) <= 120:
                heading_title = candidate_title
                break

    for header_tag in soup.find_all("header"):
        header_tag.decompose()

    title = heading_title or head_title or Path(urlparse(source_url).path).stem or "Chương mới"
    if convert_t2s:
        title = _t2s.convert(title)

    container = _pick_content_container(soup, content_selector=content_selector)
    raw_lines = _extract_container_lines(container)

    filtered_lines: list[str] = []
    for ln in raw_lines:
        if _NAV_BOILERPLATE_RE.match(ln):
            continue
        if any(pat.match(ln) for pat in AD_LINE_PATTERNS):
            continue
        filtered_lines.append(ln)

    normalized_body = normalize_chinese("\n".join(filtered_lines), convert_t2s=convert_t2s)
    body_lines = normalized_body.splitlines()
    if body_lines and body_lines[0].strip() == title.strip():
        normalized_body = "\n".join(body_lines[1:]).strip()

    if len(normalized_body.strip()) < 20:
        raise UrlImportError(f"Không trích xuất được nội dung chương đủ dài từ {source_url}.")

    if custom_pattern.strip():
        chapters = split_chapters(
            normalized_body,
            custom_pattern=custom_pattern,
            fallback_title=title,
        )
        if chapters:
            return chapters

    ctype, dlabel = classify_chapter_title(title)
    return [
        ParsedChapter(
            title_raw=title.strip(),
            content_raw=normalized_body.strip(),
            volume_title="",
            chapter_type=ctype,
            display_label=dlabel,
            content_hash=compute_content_hash(normalized_body),
        )
    ]


def _looks_like_html(raw_bytes: bytes) -> bool:
    head = raw_bytes[:512].lstrip().lower()
    return head.startswith((b"<!doctype", b"<html", b"<head", b"<body", b"<?xml"))


def parse_fetched_resource(
    resource: FetchedUrlResource,
    convert_t2s: bool = True,
    custom_pattern: str = "",
    content_selector: str = "",
) -> list[ParsedChapter]:
    """Parse downloaded bytes (HTML, TXT, or EPUB) into ParsedChapter items."""
    path_lower = urlparse(resource.final_url).path.lower()
    ct = resource.content_type

    if path_lower.endswith(".epub") or "application/epub" in ct:
        chapters = parse_epub_bytes(resource.raw_bytes, convert_t2s=convert_t2s)
        if not chapters:
            raise UrlImportError(f"Không tách được chương nào từ file EPUB tại {resource.final_url}.")
        return chapters

    is_plain_text = (
        ct.startswith("text/plain")
        or (path_lower.endswith(".txt") and not _looks_like_html(resource.raw_bytes))
    )
    if is_plain_text:
        decoded = decode_text_bytes(resource.raw_bytes)
        normalized = normalize_chinese(decoded, convert_t2s=convert_t2s)
        fallback = Path(urlparse(resource.final_url).path).stem or "Chương mới"
        chapters = split_chapters(
            normalized,
            custom_pattern=custom_pattern,
            fallback_title=fallback,
        )
        if not chapters:
            raise UrlImportError(f"Không tách được chương nào từ file TXT tại {resource.final_url}.")
        return chapters

    html_text = decode_html_bytes(resource.raw_bytes, header_charset=resource.charset)
    return extract_chapters_from_html(
        html_text=html_text,
        source_url=resource.final_url,
        convert_t2s=convert_t2s,
        custom_pattern=custom_pattern,
        content_selector=content_selector,
    )


async def fetch_and_parse_url(
    url: str,
    convert_t2s: bool = True,
    custom_pattern: str = "",
    content_selector: str = "",
) -> list[ParsedChapter]:
    """Fetch a single URL in a worker thread and parse it into ParsedChapter items."""
    resource = await asyncio.to_thread(_fetch_url_sync, url)
    return parse_fetched_resource(
        resource=resource,
        convert_t2s=convert_t2s,
        custom_pattern=custom_pattern,
        content_selector=content_selector,
    )
