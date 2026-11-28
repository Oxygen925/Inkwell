# Inkwell

장편 소설과 캐릭터 채팅을 LLM과 함께 쓰기 위한 로컬 하네스입니다. 모델이 장면을 쓰고, 하네스가 설정·기억·줄거리를 관리하고 검사합니다. 작가는 단계마다 고르고 고칩니다.

> 개인 프로젝트이고 아직 실험 단계입니다. 지금은 소설 모드만 동작합니다. 문서와 화면은 한국어입니다.

## 할 수 있는 것

- **작품 초안 만들기**: 전제 한두 줄에서 시작해 배경, 인물, 관계와 비밀, 줄거리, 인물별 예시를 단계마다 만들고 고릅니다.
- **장면 집필 루프**: 기획(장면 계약과 시나리오) → 집필 → 검수 → 사실 추출 → 요약을 돌립니다. 필요한 곳에서 멈춰 승인을 받습니다.
- **장기 기억**: 장면에서 사실을 뽑아 현재 상태를 계산하고, 누가 무엇을 아는지 구분해 다음 장면의 지시에 싣습니다.
- **문체 교정과 실험**: 상투 표현과 번역투를 검사합니다. 집필 원칙의 두 안을 같은 장면으로 눈을 가리고 견줄 수 있습니다.
- **버전 관리**: 장면마다 고치기, 다시 쓰기, 되감기, 버전 고르기를 할 수 있습니다.

## 실행

[Bun](https://bun.sh)이 필요합니다.

```powershell
cd app/web; bun install; bun run build
cd ../runtime; bun install; bun run start   # http://127.0.0.1:8787
```

모델은 ChatGPT 플랜 로그인(SIWC)이나 OpenRouter(환경 변수 `OPENROUTER_API_KEY`)를 씁니다. SIWC 자격 증명은 `~/.config/risu-harness`에만 저장하고, 저장소와 화면에는 두지 않습니다. 모델 없이 보려면 실행 탭에서 `mock`을 고르세요.

서버는 `127.0.0.1`에서만 열립니다.

## 구조

```
app/runtime/   Bun + TypeScript. 생성 런타임, HTTP 서버, CLI
app/web/       SvelteKit 화면 (정적 빌드를 런타임이 내보냄)
docs/          설계 문서와 변경 기록
```

자세한 사용법은 [app/README.md](app/README.md), 설계는 [docs/README.md](docs/README.md)에 있습니다.

## 라이선스

[GNU LGPL 3.0](COPYING.LESSER) (`LGPL-3.0-only`). LGPL은 GPL 3.0([COPYING](COPYING))에 추가 허가를 붙인 것이라 두 파일을 함께 둡니다.

Copyright (C) 2026 Oxygen925

`app/runtime/src/core/style/lab-sources/`의 발췌는 저작권 보호기간이 끝난 김내성(1909–1957)의 작품입니다.
