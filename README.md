# AI Usage Tray

[English](README.en.md)

Claude Code, Codex, Antigravity의 사용 한도와 작업 상태를 한 화면에서 확인하는 데스크톱 앱입니다.

![픽셀 토끼 비서와 다음 충전을 표시하는 한국어 전체 보기 및 영어 간소화 보기](docs/widget-preview.png)

예시 데이터로 렌더링한 화면입니다.

<details>
<summary>브라우저 대시보드 예시 보기</summary>

![브라우저 대시보드 예시](docs/dashboard-preview.png)

</details>

![픽셀 로봇 토끼의 대기, 작업, 입력 요청, 완료, 충전 상태](docs/rabbit_state.gif)

## 릴리즈 이력

| 버전 | 주요 변경 |
| --- | --- |
| [v1.0.8](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.8) | 앱 내 업데이트 진행률 인디케이터 추가(미니 위젯 프로그레스 바, 트레이 메뉴 단계·퍼센트 표시, 위젯 숨김 시 알림), 트레이 모드에서 Codex 실시간 조회가 `saved`(회색)로 떨어지던 `creationflags` 중복 버그 수정. |
| [v1.0.7](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.7) | 업그레이드 시 `resources\python` 잔여 파일 정리, 업데이트 실패 원인별 안내·디스크 여유 공간 사전 검사·GitHub ETag 캐싱, 화면 잠금/절전 시 크리스마스 눈 애니메이션 자동 일시정지, 로컬 대시보드 브라우저 호환성 보완. |
| [v1.0.6](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.6) | 미서명 Windows x64 릴리스에서도 GitHub HTTPS·SHA‑256·버전 검증 후 앱 내 자동 다운로드·설치·재시작 지원. |
| [v1.0.5](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.5) | 크리스마스 테마(12월 자동·수동, 눈 내림과 산타 토끼), Claude API 오류·오래된 입력 대기 보정, 로컬 서버 인증·서브프로세스 보안 강화, 중복 스캔·메모리 누수·업그레이드 잔여 파일 정리. |
| [v1.0.4](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.4) | 트레이 버전 표시와 앱 업데이트 확인, 완료 알림 재시작 복구, Antigravity 중복 작업 판별 개선, Codex 비표준 한도 지원. |
| [v1.0.3](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.3) | Antigravity·Claude Code 작업 감지 개선, 기본 갱신 5분, 백그라운드 조회 보호, 위젯 재연결, Windows 설치·제거 개선. |
| [v1.0.2](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.2) | 픽셀 토끼 동작 5종, 다음 충전 표시, 1·3·5·10분 조회 간격. Windows Terminal 팝업 재발과 Codex 작업 감지 누락 수정. |
| [v1.0.1](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.1) | 위젯 크기 확대, 5시간·주간 게이지와 초기화 시각, 한도 재설정 알림, 데스크톱 앱 전환 개선. |
| [v1.0.0](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.0) | Windows 첫 공개. 세 에이전트 사용량, 미니 위젯, 완료 알림, 로그인 자동 실행. |

## Windows 설치

1. [최신 릴리스](https://github.com/hoyo870/agent-usage-tray/releases/latest)에서 `AI-Usage-Tray-Setup-x64.exe`를 받습니다.
2. 실행 중인 AI Usage Tray를 트레이 메뉴에서 종료한 뒤 설치 마법사를 실행합니다. **로그인 시 자동 실행**은 새로 설치할 때 기본으로 선택되어 있으며, 업데이트 설치에서는 기존 선택을 유지합니다.
3. 앱을 실행하면 작업표시줄 알림 영역에 토끼와 막대그래프 모양의 아이콘이 표시됩니다. 아이콘이 보이지 않으면 작업표시줄에서 숨겨진 아이콘을 펼쳐 확인하세요.

설치본은 Windows x64용이며, 앱 실행에 필요한 Electron과 Python을 포함합니다. 각 서비스의 사용량을 조회하려면 해당 서비스의 CLI가 설치되어 있고 로그인되어 있어야 합니다. 첫 실행에서 앱이 설치된 CLI를 찾고, 발견하지 못한 에이전트는 **미설치**로 표시합니다.

## 사용 방법

- **미니 위젯**의 두 보기에서 5시간·주간 사용률과 작업 상태를 확인합니다. 각 게이지에 마우스를 올리면 해당 한도의 초기화 시각을 볼 수 있습니다. 전체 보기에는 최근 작업명도 표시됩니다. 상단을 드래그해 위치를 옮기고, 화살표 버튼으로 보기를 전환할 수 있습니다. 위젯을 숨기거나 다시 열려면 트레이 메뉴의 **미니 위젯**을 사용하세요.
- **토끼 비서**는 대기 중, 작업 중, 입력 대기, 확인할 완료, 한도 충전에 따라 표정과 동작을 바꿉니다. 토끼를 클릭하면 해당 에이전트 앱을 엽니다. **다음 충전**은 이미 사용한 한도 중 가장 먼저 초기화되는 한도와 남은 시간을 표시합니다.
- **에이전트 카드**를 클릭하면 해당 데스크톱 앱을 열거나 열린 창으로 전환합니다. Codex 카드는 통합 ChatGPT 데스크톱 앱도 인식합니다. Windows에서는 Antigravity 데스크톱 앱이 없을 때 설치된 Gemini 앱을 대신 엽니다. Antigravity와 Gemini가 실행 중이면 기존 창으로 전환을 시도합니다. Gemini를 열어도 Antigravity 완료 표시가 유지됩니다.
- **트레이 메뉴**에서 5시간·7일 사용률을 확인합니다. **한도 조회 간격**에서 1분, 3분, 5분, 10분 중 고를 수 있습니다. 기본값은 5분이며, 선택한 간격은 다음 실행에도 유지됩니다. **지금 새로고침**으로 즉시 조회할 수 있습니다. 트레이 아이콘을 우클릭한 뒤 **표시 언어 / Language**에서 한국어 또는 영어를 고를 수 있습니다.
- 트레이 우클릭 메뉴에서 현재 앱 버전을 확인할 수 있습니다. Windows x64 설치판은 실행 직후와 이후 1시간마다 GitHub의 새 정식 릴리스를 확인합니다. 메뉴의 **앱 업데이트 확인**을 누르면 즉시 확인합니다. GitHub HTTPS 주소, 파일 크기, SHA‑256, 제품명·버전을 검증한 뒤 승인 시 자동으로 다운로드·설치·재시작합니다(코드 서명이 포함된 배포판은 게시자 서명도 함께 검증). 설치 또는 새 버전 시작에 실패하면 이전 버전을 복구합니다.
- **대시보드**는 위젯의 브라우저 아이콘 또는 트레이 메뉴의 **대시보드 열기**로 엽니다. 에이전트에서 확인 가능한 모델, 추론 레벨, 초기화 시각과 모델별 한도를 표시합니다.
- **완료 알림**을 켜면 감지한 작업 완료를 운영체제 알림으로 표시합니다. 작업 상태와 알림은 각 에이전트가 남기는 로컬 기록에 따라 달라집니다.
- **한도 재설정 알림**은 자동·수동 새로고침에서 5시간 또는 주간 한도의 재설정이 확인되면 위젯에 표시됩니다. 위젯을 숨긴 동안 확인된 알림은 다시 열면 표시됩니다.
- 트레이 우클릭 메뉴의 **크리스마스 테마**는 기본으로 PC 현지 날짜 기준 12월 1~25일에 켜집니다. **항상 켜기**와 **끄기**도 선택할 수 있습니다. 위젯에 눈이 내리고, 에이전트가 모두 대기 중이면 토끼가 산타 모자를 씁니다.

위젯의 `~` 표시는 마지막으로 저장한 사용률이고, `—`는 표시할 사용률이 없는 상태입니다. 사용률 조회에는 로그인된 CLI가 쓰이고, 작업 정보는 이 PC의 에이전트 기록에서 읽습니다. 앱이 제공하는 브라우저 대시보드는 로컬 주소에서 열립니다.

Antigravity 작업 감지는 데스크톱과 CLI의 로컬 기록을 함께 확인합니다. Claude Code는 로컬 세션 기록을 사용하며, Windows에서는 실행 중인 세션이 보고하는 작업 상태도 확인합니다.

Antigravity CLI의 슬래시 명령이 비활성화된 경우 트레이는 Antigravity 사용량 조회를 건너뜁니다. 브라우저 대시보드의 초기화 시각과 최근 조회 시각은 PC의 시간대로 표시됩니다.

## 보안 및 백그라운드 조회 안내

- **토큰/한도 소모 없음**: Claude Code(`/usage`, `/model`), Codex(`app-server`의 `account/rateLimits/read`), Antigravity(`/quota`) 조회는 모델 추론을 실행하지 않는 메타데이터 명령만 사용합니다.
- **읽기 전용 로컬 기록 확인**: 작업 상태와 완료 알림은 이 PC의 로컬 세션 기록(`~/.claude`, `~/.codex`, `~/.gemini`)을 읽기 전용으로만 확인하며, 대화 본문을 외부로 전송하지 않습니다.
- **로컬 전용 서버**: 브라우저 대시보드와 API는 `127.0.0.1` 로컬 주소에만 바인딩되며, 트레이 전용 토큰 및 `Origin` 헤더 검증을 적용합니다.

## macOS 빌드 (실험적 · 미검증)

> **주의**: 현재 공식 지원 및 검증된 플랫폼은 **Windows x64**입니다. macOS 빌드 스크립트는 실험적 단계이며 실제 Mac 하드웨어에서 설치·실행이 검증되지 않았습니다.

현재 배포 설치본은 Windows x64용입니다. 아래 명령으로 Mac에서 Apple Silicon 또는 Intel용 `.app` ZIP과 `.pkg`를 만들 수 있습니다. 빌드 결과는 `tray/dist/`에 저장됩니다.

```sh
# Apple Silicon
python3 -B tray/build.py mac-arm64 --mac-pkg

# Intel
python3 -B tray/build.py mac-x64 --mac-pkg
```

`.app` ZIP은 WSL에서도 생성할 수 있습니다. 이 경우 `--signer`에 Linux용 `rcodesign` 실행 파일을 지정합니다. `.pkg`는 macOS의 `pkgbuild`로 만듭니다. 현재 스크립트의 Mac 앱 서명은 개발용 ad-hoc 서명입니다. Developer ID 서명과 Apple 공증은 별도입니다.

## Windows 설치본 빌드

개발 환경에 Python 3.12 이상과 [rcedit](https://github.com/electron/rcedit/releases), [NSIS](https://nsis.sourceforge.io/Download)를 준비한 뒤 프로젝트 루트에서 실행합니다.

```powershell
python -B tray/build.py windows-x64 --resource-editor "C:\path\rcedit-x64.exe" --installer "C:\path\makensis.exe"
```

빌드 스크립트는 Electron과 Python 배포 파일의 SHA-256을 검증합니다. 설치 마법사와 개발용 ZIP은 `tray/dist/`에 저장됩니다. 브라우저 대시보드만 개발 환경에서 열려면 `python -B server.py --open`을 실행하세요.

서명된 릴리스의 앱 내 설치를 지원하려면 설치본 서명에 사용할 Windows 코드 서명 인증서의 SHA‑256 지문을 `--update-signer-sha256`으로 지정하고, 완성된 설치본에 해당 인증서로 Authenticode 서명을 적용하세요.

## 라이선스

프로젝트 코드는 [MIT 라이선스](LICENSE)를 따릅니다. 포함된 런타임과 수집 코드에 대한 설명은 [제3자 고지](THIRD_PARTY_NOTICES.md)에서 확인할 수 있습니다. AI Usage Tray는 각 에이전트 제공사와 독립적인 프로젝트입니다.
