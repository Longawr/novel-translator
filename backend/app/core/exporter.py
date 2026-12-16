import html
import io
from typing import Any

from ebooklib import epub


def export_project_txt(project_title: str, chapters: list[dict[str, Any]]) -> bytes:
    """Export translated chapters to a single UTF-8 TXT file."""
    blocks: list[str] = [project_title, "=" * 40, ""]
    last_volume = ""
    for ch in chapters:
        vol = (ch.get("volume_title") or "").strip()
        if vol and vol != last_volume:
            blocks.append(f"### {vol} ###")
            blocks.append("")
            last_volume = vol
        title = ch["title_translated"] or ch["title_raw"] or f"Chương {ch['chapter_index']}"
        body = ch["content_translated"] or ch["content_raw"]
        blocks.append(title)
        blocks.append("-" * len(title))
        blocks.append(body)
        blocks.append("")
    return "\n".join(blocks).encode("utf-8")


def export_project_epub(project_title: str, chapters: list[dict[str, Any]]) -> bytes:
    """Export translated chapters to a valid EPUB archive."""
    book = epub.EpubBook()
    book.set_identifier(f"novel-translator-{abs(hash(project_title))}")
    book.set_title(project_title)
    book.set_language("vi")

    epub_chapters: list[epub.EpubHtml] = []
    for ch in chapters:
        title = ch["title_translated"] or ch["title_raw"] or f"Chương {ch['chapter_index']}"
        body = ch["content_translated"] or "[Chưa dịch]"
        paragraphs_html = "".join(
            f"<p>{html.escape(line)}</p>" for line in body.splitlines() if line.strip()
        )
        c = epub.EpubHtml(
            title=title,
            file_name=f"chap_{ch['chapter_index']:04d}.xhtml",
            lang="vi",
        )
        c.content = f"<h2>{html.escape(title)}</h2>{paragraphs_html}"
        book.add_item(c)
        epub_chapters.append(c)

    book.toc = tuple(epub_chapters)
    book.add_item(epub.EpubNcx())
    book.add_item(epub.EpubNav())
    book.spine = ["nav", *epub_chapters]

    buf = io.BytesIO()
    epub.write_epub(buf, book)
    return buf.getvalue()
