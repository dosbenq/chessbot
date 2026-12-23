"""The site's pages carry what search engines and link previews need (#393)."""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
CHECK = ROOT / "scripts" / "check_pages.mjs"

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")


def check(folder: Path) -> subprocess.CompletedProcess:
    return subprocess.run(["node", str(CHECK), str(folder)], capture_output=True, text=True)


def copy_pages(target: Path) -> Path:
    for path in (ROOT / "site").iterdir():
        if path.suffix in {".html", ".xml", ".txt"}:
            shutil.copy(path, target)
    return target


def test_every_page_is_in_order() -> None:
    result = check(ROOT / "site")
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize(
    ("old", "new", "problem"),
    [
        ("<title>", "<title></title><title>", "endgames.html: no title"),
        ('name="description"', 'name="x"', "endgames.html: no description"),
        ('rel="canonical"', 'rel="x"', "endgames.html: the main address"),
        ('property="og:image"', 'property="x"', "endgames.html: no og:image"),
        ("<title>", '<meta name="robots" content="noindex"><title>', "endgames.html: says noindex but is in the sitemap"),
    ],
)
def test_a_page_that_lacks_something_fails(tmp_path: Path, old: str, new: str, problem: str) -> None:
    page = copy_pages(tmp_path) / "endgames.html"
    text = page.read_text(encoding="utf-8")
    assert old in text
    page.write_text(text.replace(old, new, 1), encoding="utf-8")
    result = check(tmp_path)
    assert result.returncode == 1
    assert problem in result.stdout


def test_two_pages_with_one_title_fail(tmp_path: Path) -> None:
    pages = copy_pages(tmp_path)
    html = (pages / "endgames.html").read_text(encoding="utf-8")
    title = html[html.index("<title>") : html.index("</title>")]
    other = (pages / "openings.html").read_text(encoding="utf-8")
    old = other[other.index("<title>") : other.index("</title>")]
    (pages / "openings.html").write_text(other.replace(old, title), encoding="utf-8")
    result = check(pages)
    assert result.returncode == 1
    assert "openings.html: same title as endgames.html" in result.stdout
