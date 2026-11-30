"""import만 하면 표준 출력·오류를 UTF-8로 바꾼다.

Windows에서 파이프로 연결된 파이썬은 콘솔 코드페이지(한국어 Windows는 cp949)로 출력해서, 부모가 UTF-8로 읽으면
UnicodeDecodeError가 난다(예약 실행의 refresh()가 collect.py 출력을 읽다 겪었다). pythonw처럼 출력이 없으면 아무것도 하지 않는다.
"""
import sys

for _stream in (sys.stdout, sys.stderr):
    if _stream is not None and hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
