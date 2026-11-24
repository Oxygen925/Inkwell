// 조립 뿌리. 코어에 어떤 모듈을 끼울지 여기서 정한다.
// 코어(src/core)는 모듈(src/modules)을 import하지 않는다. 엔진, CLI, 테스트는 이 파일을 먼저 불러 모듈을 끼운다.

import { install } from "./core/kernel/module.ts";
import { memory } from "./modules/memory/index.ts";
import { plot } from "./modules/plot/index.ts";

/** 끼우는 순서가 단계의 순서다 (같은 단계에 여러 모듈이 등록하면 이 순서로 돈다) */
export const MODULES = [memory, plot];

for (const m of MODULES) install(m);
