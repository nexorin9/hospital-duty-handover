#!/usr/bin/env python3
"""
真实运行截图采集（task 14）：
- 终端主屏满数据 / 空态 / 错态（模型不可达 + DB 不可达）：用真实 CLI stdout 或真实渲染函数输出，
  逐字渲染成 PNG（不改一个字，只做终端样式呈现）。
- 报告页 package.html 三档视口（1440 / 1024 / 768）：真实导出的 HTML 用 Chrome headless 截图。
- xlsx 清单片段：读取真实导出的 xlsx，把前若干行渲染成表格 PNG（真实数据，非设计稿）。
所有输入都来自本轮真实跑批产物，不含概念图或设计稿。
"""
import json
import os
import re
import subprocess
import unicodedata
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "docs" / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)
TMP = Path("/tmp/duty-shots")
TMP.mkdir(parents=True, exist_ok=True)

# 所有栅格化色值只从设计令牌真源读取，源码不散写裸色值（tokens 纪律）
_TOKENS = json.loads((ROOT / "design-system" / "default" / "tokens.json").read_text(encoding="utf8"))
_L = _TOKENS["color"]["light"]
_D = _TOKENS["color"]["dark"]
C = {
    "term_bg": _D["surface"],            # 终端底色
    "term_bar": _D["surface-header"],    # 终端标题栏
    "term_title": _D["text-muted"],      # 标题栏文字
    "term_text": _D["text"],             # 终端正文
    "term_error": _D["danger"],          # 错态文字
    "term_warn": _D["warning"],          # 脏行提示
    "sheet_bg": _L["surface-raised"],    # 表格底
    "sheet_zebra": _L["surface"],        # 斑马纹
    "sheet_head": _L["surface-header"],  # 表头底
    "sheet_border": _L["border"],        # 分隔线
    "sheet_text": _L["text"],            # 表格正文
    "sheet_accent": _L["accent"],        # 表头强调
}
# 终端窗口三色交通灯（终端 chrome，不属于产品 UI 令牌，集中在此一处声明）
_TRAFFIC = ("#ff5f57", "#febc2e", "#28c840")

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FONT_CANDIDATES = [
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Light.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/System/Library/Fonts/Supplemental/Menlo.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
]


def mono_font(size):
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def render_terminal(title, text, out_name):
    """把真实终端文本逐字渲染成深色终端窗口 PNG。"""
    font = mono_font(15)
    lines = text.rstrip("\n").split("\n")
    pad = 22
    line_h = 22

    def text_w(s):
        w = 0
        for ch in s:
            w += 15 if unicodedata.east_asian_width(ch) in ("W", "F") else 8
        return w

    width = min(1400, max(820, max(text_w(l) for l in lines) + pad * 2))
    height = pad * 2 + 34 + line_h * len(lines)
    img = Image.new("RGB", (width, height), C["term_bg"])
    d = ImageDraw.Draw(img)
    # 终端标题栏
    d.rectangle([0, 0, width, 34], fill=C["term_bar"])
    for i, c in enumerate(_TRAFFIC):
        d.ellipse([14 + i * 22, 12, 26 + i * 22, 24], fill=c)
    d.text((100, 9), title, font=mono_font(13), fill=C["term_title"])
    y = 34 + pad
    for line in lines:
        clean = re.sub(r"\x1b\[[0-9;]*m", "", line)
        color = C["term_text"]
        if clean.startswith("[错误]"):
            color = C["term_error"]
        elif "跳过" in clean and "ROW_FIELD" in clean:
            color = C["term_warn"]
        d.text((pad, y), clean, font=font, fill=color)
        y += line_h
    img.save(SHOTS / out_name)
    print(f"  wrote {out_name} ({width}x{height})")


def render_xlsx(table_rows, out_name):
    """把真实导出的 xlsx 前若干行渲染成表格 PNG。"""
    from openpyxl import load_workbook
    wb = load_workbook(table_rows, read_only=True, data_only=True)
    ws = wb.active
    rows = []
    for i, row in enumerate(ws.iter_rows(values_only=True)):
        rows.append(["" if v is None else str(v) for v in row])
        if i >= 11:
            break
    wb.close()
    headers = rows[0][:7]
    body = [r[:7] for r in rows[1:]]
    col_w = [175, 105, 110, 155, 145, 100, 100]  # 请求号 责任人 已耗时 依据条款 下一班动作 交班签字 接班签字
    font = mono_font(13)
    pad = 20
    row_h = 34
    width = sum(col_w) + pad * 2
    height = pad * 2 + row_h * (len(body) + 1) + 30
    img = Image.new("RGB", (width, height), C["sheet_bg"])
    d = ImageDraw.Draw(img)
    d.text((pad, 8), "跨班移交清单.xlsx（真实导出片段）", font=mono_font(13), fill=C["sheet_text"])
    y = pad + 24
    x = pad
    for j, h in enumerate(headers):
        d.rectangle([x, y, x + col_w[j], y + row_h], fill=C["sheet_head"], outline=C["sheet_border"])
        d.text((x + 6, y + 8), h[:12], font=font, fill=C["sheet_accent"])
        x += col_w[j]
    y += row_h
    def cell_w(s):
        return sum(15 if unicodedata.east_asian_width(c) in ("W", "F") else 8 for c in s)
    def fit(s, maxpx):
        out = ""
        for ch in s:
            if cell_w(out + ch) > maxpx - 14:
                break
            out += ch
        return out
    for ri, row in enumerate(body):
        x = pad
        for j in range(len(headers)):
            val = row[j] if j < len(row) else ""
            d.rectangle([x, y, x + col_w[j], y + row_h], fill=C["sheet_bg"] if ri % 2 == 0 else C["sheet_zebra"], outline=C["sheet_border"])
            d.text((x + 6, y + 8), fit(val, col_w[j]), font=font, fill=C["sheet_text"])
            x += col_w[j]
        y += row_h
    img.save(SHOTS / out_name)
    print(f"  wrote {out_name} ({width}x{height})")


def chrome_shot(html_path, out_name, width, height):
    out = SHOTS / out_name
    cmd = [
        CHROME, "--headless", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
        "--force-device-scale-factor=1", f"--window-size={width},{height}",
        f"--screenshot={out}", html_path.as_uri(),
    ]
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    print(f"  wrote {out_name} ({width}x{height})")


def main():
    print("采集终端主屏满数据 …")
    render_terminal(
        "duty-handover — 满数据",
        (TMP / "main-stdout.txt").read_text(encoding="utf8"),
        "01-terminal-full.png",
    )

    print("采集终端空态 …")
    render_terminal(
        "duty-handover — 空态",
        (TMP / "empty-stdout.txt").read_text(encoding="utf8"),
        "02-terminal-empty.png",
    )

    print("采集终端错态（模型不可达 / DB 不可达） …")
    render_terminal(
        "duty-handover — 模型不可达（degraded）",
        (TMP / "error-model-stdout.txt").read_text(encoding="utf8"),
        "03-terminal-error-model.png",
    )
    render_terminal(
        "duty-handover — DB 不可达",
        (TMP / "error-db-stdout.txt").read_text(encoding="utf8"),
        "04-terminal-error-db.png",
    )

    print("采集 xlsx 清单片段 …")
    render_xlsx(ROOT / "out" / "2026-11-18-夜" / "跨班移交清单.xlsx", "05-xlsx-ledger.png")

    print("采集报告页三档视口 …")
    html = ROOT / "out" / "2026-11-18-夜" / "package.html"
    chrome_shot(html, "06-report-1440.png", 1440, 1000)
    chrome_shot(html, "07-report-1024.png", 1024, 900)
    chrome_shot(html, "08-report-768.png", 768, 900)

    print("完成：", len(list(SHOTS.glob("*.png"))), "张 PNG")


if __name__ == "__main__":
    main()
