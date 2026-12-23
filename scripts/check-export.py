"""Check the isolated browser workflow export with a second XLSX reader."""
from pathlib import Path
from zipfile import ZipFile
from openpyxl import load_workbook

path = Path(__file__).resolve().parents[1] / ".evidence" / "成员测试.xlsx"
with ZipFile(path) as archive:
    assert archive.testzip() is None
book = load_workbook(path)
assert book.sheetnames == ["项目清单", "任务明细", "成员分工", "周交片"]
for sheet, rows in zip(book, [2, 4, 3, 1]):
    assert sheet.freeze_panes == "C2", sheet.title
    assert sheet.auto_filter.ref == sheet.dimensions, sheet.title
    assert sheet.max_row == rows, sheet.title
    assert all(c.data_type not in ("e", "f") for row in sheet for c in row)
tasks = book["任务明细"]
assert tasks["F2"].is_date
assert tasks["E2"].value == "李美（原成员）" and tasks["G2"].value == "已完成"
assert tasks["E3"].value == "周梨"
assert tasks["E4"].value == "方源" and tasks["I4"].value == "场景设定"
assert sum(r[5] for r in list(book["成员分工"].values)[1:]) == 2
print("已独立验证 Excel 文件结构、日期、署名、任务交接和成员统计")
