# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.12.0](https://github.com/Crearize/ai-dev-helm/compare/v3.11.1...v3.12.0) (2027-01-02)


### Added

* 実装の全探索テストの仕組みを足し、既定の枝が main でない製品を main と同じに扱う ([#286](https://github.com/Crearize/ai-dev-helm/issues/286)) ([#287](https://github.com/Crearize/ai-dev-helm/issues/287)) ([17c30fe](https://github.com/Crearize/ai-dev-helm/commit/17c30fe538b12bcf37ae78b7a0792282dbf5834d))

## [3.11.1](https://github.com/Crearize/ai-dev-helm/compare/v3.11.0...v3.11.1) (2027-01-01)


### test

* **release:** 公開の前に、導入先の写しで新しい版を試す道具を足す ([#279](https://github.com/Crearize/ai-dev-helm/issues/279)) ([#285](https://github.com/Crearize/ai-dev-helm/issues/285)) ([f2bf9b4](https://github.com/Crearize/ai-dev-helm/commit/f2bf9b477330bbf8f643a718d6ab1242cd7b259b))


### Added

* **review-budget:** 同じ枝での 2 回目の品質チェックを、全員のレビューから始められるようにする ([#279](https://github.com/Crearize/ai-dev-helm/issues/279)) ([#281](https://github.com/Crearize/ai-dev-helm/issues/281)) ([cf743cf](https://github.com/Crearize/ai-dev-helm/commit/cf743cf64ab15fdb3fb99a071af63e51d147fa6c))


### Fixed

* **hooks:** 検査の止め過ぎと見落としを直す ([#279](https://github.com/Crearize/ai-dev-helm/issues/279)) ([#282](https://github.com/Crearize/ai-dev-helm/issues/282)) ([6447dd6](https://github.com/Crearize/ai-dev-helm/commit/6447dd6eb5cb915ad7a5e32ae8fb936e17d9e1e7))
* **leftovers:** 終わった作業の片付けが、統合済みのフォルダを残すのを直す ([#279](https://github.com/Crearize/ai-dev-helm/issues/279)) ([#280](https://github.com/Crearize/ai-dev-helm/issues/280)) ([d97f9fd](https://github.com/Crearize/ai-dev-helm/commit/d97f9fd5eea19d0cb1939c507082d2def3dce534))
* **upgrade:** 途中で止まった更新を流し直せるようにし、製品の設定のコメントと文字を失わない ([#279](https://github.com/Crearize/ai-dev-helm/issues/279)) ([#284](https://github.com/Crearize/ai-dev-helm/issues/284)) ([d000b3c](https://github.com/Crearize/ai-dev-helm/commit/d000b3ca3d3ad874b357a8554bcd9de462e8b679))

## [3.11.0](https://github.com/Crearize/ai-dev-helm/compare/v3.10.0...v3.11.0) (2026-12-31)


### Added

* **harness:** 前からある機能を一度調べる台帳と、導入時の規則を足す ([#270](https://github.com/Crearize/ai-dev-helm/issues/270) 3/3) ([#274](https://github.com/Crearize/ai-dev-helm/issues/274)) ([6552ac5](https://github.com/Crearize/ai-dev-helm/commit/6552ac500a684aae95240607d54d65953fde39ea))
* **harness:** 危ないコマンドを実行の直前に見つける ([#269](https://github.com/Crearize/ai-dev-helm/issues/269)) ([#277](https://github.com/Crearize/ai-dev-helm/issues/277)) ([2303e0f](https://github.com/Crearize/ai-dev-helm/commit/2303e0fb78fd87a2638056dd6045df3c601645c1))
* **harness:** 設計ゲートの最初に、設計の検査を入れる ([#270](https://github.com/Crearize/ai-dev-helm/issues/270) 2/3) ([#273](https://github.com/Crearize/ai-dev-helm/issues/273)) ([e472d19](https://github.com/Crearize/ai-dev-helm/commit/e472d19b11eab2bb50c964f6cac4d3790fda0f09))
* **leftovers:** Docker の残り物の片付けと、切り離した起動 ([#267](https://github.com/Crearize/ai-dev-helm/issues/267) [#268](https://github.com/Crearize/ai-dev-helm/issues/268)) ([#276](https://github.com/Crearize/ai-dev-helm/issues/276)) ([9a5ccb0](https://github.com/Crearize/ai-dev-helm/commit/9a5ccb07167e7651d955436a5483c259ddb7ff73))
* **leftovers:** 終わった作業の残り物を一覧にして片付ける ([#266](https://github.com/Crearize/ai-dev-helm/issues/266)) ([#275](https://github.com/Crearize/ai-dev-helm/issues/275)) ([97837b8](https://github.com/Crearize/ai-dev-helm/commit/97837b81ab1a2dba18330f909e5f33cef1a7842e))
* **verify:** 設計の模型を検査する verify-design を足す ([#270](https://github.com/Crearize/ai-dev-helm/issues/270) 1/3) ([#271](https://github.com/Crearize/ai-dev-helm/issues/271)) ([99a531d](https://github.com/Crearize/ai-dev-helm/commit/99a531d14339ab70605a72594df3138a83ed137c))


### Fixed

* **quality-gate:** 関係の無いコマンドの push・merge を止めない ([#269](https://github.com/Crearize/ai-dev-helm/issues/269)) ([#278](https://github.com/Crearize/ai-dev-helm/issues/278)) ([c19f28c](https://github.com/Crearize/ai-dev-helm/commit/c19f28c70bd39efd3fb3e17ded5aac7239a8a3c0))

## [3.10.0](https://github.com/Crearize/ai-dev-helm/compare/v3.9.0...v3.10.0) (2026-12-21)


### Added

* **harness:** verify review reservations, questions and runtime adoption ([#263](https://github.com/Crearize/ai-dev-helm/issues/263)) ([#264](https://github.com/Crearize/ai-dev-helm/issues/264)) ([cddafb8](https://github.com/Crearize/ai-dev-helm/commit/cddafb83faa809c9bca874268e376cd7dd6a7bcf))

## [3.9.0](https://github.com/Crearize/ai-dev-helm/compare/v3.8.0...v3.9.0) (2026-12-19)


### Added

* **harness:** 3.9.0 PR 1 - drop the unused skills and the superpowers sync ([#256](https://github.com/Crearize/ai-dev-helm/issues/256)) ([#258](https://github.com/Crearize/ai-dev-helm/issues/258)) ([a816aa7](https://github.com/Crearize/ai-dev-helm/commit/a816aa7da3a92d05542507a8a8c13385d4327c51))
* **harness:** 3.9.0 PR 4 - one short shared block for the three tools ([#256](https://github.com/Crearize/ai-dev-helm/issues/256)) ([#262](https://github.com/Crearize/ai-dev-helm/issues/262)) ([9e5f753](https://github.com/Crearize/ai-dev-helm/commit/9e5f753ec279b9fc4867f833331a2860d4c6afe8))


### Changed

* **quality-check:** 3.9.0 PR 3 - split the references by when they are read ([#256](https://github.com/Crearize/ai-dev-helm/issues/256)) ([#261](https://github.com/Crearize/ai-dev-helm/issues/261)) ([d92c36d](https://github.com/Crearize/ai-dev-helm/commit/d92c36de94329534397e9287fa518f3edb9150ea))


### Documentation

* **harness:** 3.9.0 PR 2 - split the policy documents by when they are read ([#256](https://github.com/Crearize/ai-dev-helm/issues/256)) ([#260](https://github.com/Crearize/ai-dev-helm/issues/260)) ([17618c2](https://github.com/Crearize/ai-dev-helm/commit/17618c27d638a35b49befec4a62d967c92a8f95a))

## [3.8.0](https://github.com/Crearize/ai-dev-helm/compare/v3.7.3...v3.8.0) (2026-11-22)


### Added

* **harness:** 3.8.0 PR 1 - review limit 5, rework on stagnation, safe-side deviations, free short tests ([#248](https://github.com/Crearize/ai-dev-helm/issues/248)) ([#249](https://github.com/Crearize/ai-dev-helm/issues/249)) ([3cea289](https://github.com/Crearize/ai-dev-helm/commit/3cea289ac12bc231c358db39685bcc6d1928ec52))
* **harness:** 3.8.0 PR 2 - owner-guard: ask by class, check before asking, no user operations ([#248](https://github.com/Crearize/ai-dev-helm/issues/248)) ([#254](https://github.com/Crearize/ai-dev-helm/issues/254)) ([b648caf](https://github.com/Crearize/ai-dev-helm/commit/b648caf6c456429b9f6722b36271c12e0d4238db))
* **harness:** 3.8.0 PR 3 - final message: what was checked and what remains ([#248](https://github.com/Crearize/ai-dev-helm/issues/248)) ([#251](https://github.com/Crearize/ai-dev-helm/issues/251)) ([9ea5858](https://github.com/Crearize/ai-dev-helm/commit/9ea5858abb6b9d2ad23b8be4ead47b176988f7f2))
* **harness:** 3.8.0 PR 4 - client-facing changes fix medium findings too; candidate 48 ([#248](https://github.com/Crearize/ai-dev-helm/issues/248)) ([#253](https://github.com/Crearize/ai-dev-helm/issues/253)) ([232ddfd](https://github.com/Crearize/ai-dev-helm/commit/232ddfd58bcd70d9fe30b5fd73919615e81de0a8))
* **harness:** 3.8.0 PR 5 - bundle runtime dependencies to pin them ([#248](https://github.com/Crearize/ai-dev-helm/issues/248)) ([#252](https://github.com/Crearize/ai-dev-helm/issues/252)) ([a2a5255](https://github.com/Crearize/ai-dev-helm/commit/a2a5255181b471e46a11d189d984e11d0274aafd))

## [3.7.3](https://github.com/Crearize/ai-dev-helm/compare/v3.7.2...v3.7.3) (2026-11-15)


### Fixed

* **harness:** 3.7.3 PR 1 - tests, hooks and superpowers sync ([#241](https://github.com/Crearize/ai-dev-helm/issues/241)) ([#242](https://github.com/Crearize/ai-dev-helm/issues/242)) ([64b7d9d](https://github.com/Crearize/ai-dev-helm/commit/64b7d9d9f418166ff03a7ac0027f8ba06f6d39dd))
* **harness:** 3.7.3 PR 2 - quality-check: reproduce a behaviour high first; denyCommands example ([#241](https://github.com/Crearize/ai-dev-helm/issues/241)) ([#245](https://github.com/Crearize/ai-dev-helm/issues/245)) ([99ad539](https://github.com/Crearize/ai-dev-helm/commit/99ad539123485f2a572d75d3224a5bbdc021bdc8))
* **harness:** 3.7.3 PR 3 - Codex registrations ([#241](https://github.com/Crearize/ai-dev-helm/issues/241)) ([#243](https://github.com/Crearize/ai-dev-helm/issues/243)) ([cbdc32f](https://github.com/Crearize/ai-dev-helm/commit/cbdc32ff486734395bae46ed8e0c7e9f60520c42))
* **harness:** 3.7.3 PR 4 - upgrade and documents ([#241](https://github.com/Crearize/ai-dev-helm/issues/241)) ([#246](https://github.com/Crearize/ai-dev-helm/issues/246)) ([29f8049](https://github.com/Crearize/ai-dev-helm/commit/29f8049884a7d910660df97aa60c717e909b7b1c))
* **harness:** 3.7.3 PR 5 - dev dependencies; read-ruled false positives are checked too ([#241](https://github.com/Crearize/ai-dev-helm/issues/241)) ([#247](https://github.com/Crearize/ai-dev-helm/issues/247)) ([abe9e16](https://github.com/Crearize/ai-dev-helm/commit/abe9e1640e005b49ff4a1b9d5b165885eb0a4cdc))

## [3.7.2](https://github.com/Crearize/ai-dev-helm/compare/v3.7.1...v3.7.2) (2026-11-09)


### Fixed

* **harness:** 3.7.2 PR 1 - security hardening ([#234](https://github.com/Crearize/ai-dev-helm/issues/234)) ([#238](https://github.com/Crearize/ai-dev-helm/issues/238)) ([0412bc3](https://github.com/Crearize/ai-dev-helm/commit/0412bc381402c415188a2bfe7338c01ab29e5573))
* **harness:** 3.7.2 PR 2 - superpowers sync to v7.0.2 ([#234](https://github.com/Crearize/ai-dev-helm/issues/234)) ([#235](https://github.com/Crearize/ai-dev-helm/issues/235)) ([ac2adc6](https://github.com/Crearize/ai-dev-helm/commit/ac2adc6a8e55e8f3c77bc9748f17a7a3a5b29537))
* **harness:** 3.7.2 PR 3 - gate and hook registration ([#234](https://github.com/Crearize/ai-dev-helm/issues/234)) ([#239](https://github.com/Crearize/ai-dev-helm/issues/239)) ([b097b90](https://github.com/Crearize/ai-dev-helm/commit/b097b90c6fefb5ca3995334800c567c1fc04a68d))
* **harness:** 3.7.2 PR 4 - upgrade and render fixes ([#234](https://github.com/Crearize/ai-dev-helm/issues/234)) ([#237](https://github.com/Crearize/ai-dev-helm/issues/237)) ([0c88837](https://github.com/Crearize/ai-dev-helm/commit/0c88837a5d385ee833e1f4af83f488bbcb0d3f87))
* **harness:** 3.7.2 PR 5 - context-handoff and question-tool rule ([#234](https://github.com/Crearize/ai-dev-helm/issues/234)) ([#236](https://github.com/Crearize/ai-dev-helm/issues/236)) ([1dc519c](https://github.com/Crearize/ai-dev-helm/commit/1dc519cff6a49f753e718809dd6c5d85ec7f859c))

## [3.7.1](https://github.com/Crearize/ai-dev-helm/compare/v3.7.0...v3.7.1) (2026-10-27)


### Fixed

* **harness:** 3.7.1 PR 1 - gate: Monitor, protected branches, denyCommands, Cursor ([#227](https://github.com/Crearize/ai-dev-helm/issues/227)) ([#231](https://github.com/Crearize/ai-dev-helm/issues/231)) ([39a500d](https://github.com/Crearize/ai-dev-helm/commit/39a500d72539cc03fc2db55d6d92d56b64aad9ad))
* **harness:** 3.7.1 PR 2 - context-handoff for Codex ([#227](https://github.com/Crearize/ai-dev-helm/issues/227)) ([#230](https://github.com/Crearize/ai-dev-helm/issues/230)) ([1c3e343](https://github.com/Crearize/ai-dev-helm/commit/1c3e343dfa5fb975e4d55e2b539f62b2934ab2fb))
* **harness:** 3.7.1 PR 3 - upgrade, CLI and docs ([#227](https://github.com/Crearize/ai-dev-helm/issues/227)) ([#228](https://github.com/Crearize/ai-dev-helm/issues/228)) ([415ceef](https://github.com/Crearize/ai-dev-helm/commit/415ceef23c54e81bff7cc8e79408f9a818ccff73))

## [3.7.0](https://github.com/Crearize/ai-dev-helm/compare/v3.6.0...v3.7.0) (2026-10-25)


### Added

* **harness:** 3.7.0 PR 1 - release exemption, superpowers v7.0.1, Node 20.19, small items ([#220](https://github.com/Crearize/ai-dev-helm/issues/220)) ([#221](https://github.com/Crearize/ai-dev-helm/issues/221)) ([e0fd4c6](https://github.com/Crearize/ai-dev-helm/commit/e0fd4c690190a35219e60e3cc64f225133bc435d))
* **harness:** 3.7.0 PR 2 - one place for each rule, split skills ([#220](https://github.com/Crearize/ai-dev-helm/issues/220)) ([#223](https://github.com/Crearize/ai-dev-helm/issues/223)) ([647bd5f](https://github.com/Crearize/ai-dev-helm/commit/647bd5f1f8c78118515cefe4bd58eb569df1a2f2))
* **harness:** 3.7.0 PR 3 - upgrade: render, three-way merge, verify, registrations by the hook they run ([#220](https://github.com/Crearize/ai-dev-helm/issues/220)) ([#224](https://github.com/Crearize/ai-dev-helm/issues/224)) ([adf8ce8](https://github.com/Crearize/ai-dev-helm/commit/adf8ce804d37559c427b1296be73ea350d77f4d8))
* **harness:** 3.7.0 PR 4 - hook extension points, adopter patches, skill targets, workflow, local blocks, merge-only re-check ([#220](https://github.com/Crearize/ai-dev-helm/issues/220)) ([#226](https://github.com/Crearize/ai-dev-helm/issues/226)) ([0760583](https://github.com/Crearize/ai-dev-helm/commit/076058372dd7c59e37227f31f5aa97fd37431e0a))

## [3.6.0](https://github.com/Crearize/ai-dev-helm/compare/v3.5.0...v3.6.0) (2026-10-23)


### Added

* **harness:** 3.6.0 - two review rounds with a severity scale, and a speed-first mode ([#213](https://github.com/Crearize/ai-dev-helm/issues/213)) ([#214](https://github.com/Crearize/ai-dev-helm/issues/214)) ([ffdd3ab](https://github.com/Crearize/ai-dev-helm/commit/ffdd3abc92831470c615555a102bd32c64131afa))

## [3.5.0](https://github.com/Crearize/ai-dev-helm/compare/v3.4.3...v3.5.0) (2026-10-12)


### Added

* **harness:** 3.5.0 - context-handoff keeps a record across /compact and /clear ([#207](https://github.com/Crearize/ai-dev-helm/issues/207)) ([#208](https://github.com/Crearize/ai-dev-helm/issues/208)) ([0bed297](https://github.com/Crearize/ai-dev-helm/commit/0bed297e76ccae043452c46ad571d99a00b005d3))

## [3.4.3](https://github.com/Crearize/ai-dev-helm/compare/v3.4.2...v3.4.3) (2026-10-06)


### Fixed

* **harness:** 3.4.3 - integrate-check for the remote-less integration, no-remote definition, no unscoped npx, quality-context untracked files, lint at zero ([#204](https://github.com/Crearize/ai-dev-helm/issues/204)) ([fed0139](https://github.com/Crearize/ai-dev-helm/commit/fed0139e8e144803bb8cb66cdca4afdacaf9b308))

## [3.4.2](https://github.com/Crearize/ai-dev-helm/compare/v3.4.1...v3.4.2) (2026-10-06)


### Fixed

* **harness:** 3.4.1 rollout findings - deviation record, worktree skill links, remote-less integration, X2 scope, promotion range ([#200](https://github.com/Crearize/ai-dev-helm/issues/200)) ([cbe787a](https://github.com/Crearize/ai-dev-helm/commit/cbe787a6a27de8e338795e0dcd272804762ae66a))

## [3.4.1](https://github.com/Crearize/ai-dev-helm/compare/v3.4.0...v3.4.1) (2026-10-06)


### Fixed

* **harness:** merge when there is no deviation from the design, confirm first when there is ([#197](https://github.com/Crearize/ai-dev-helm/issues/197)) ([cb4f456](https://github.com/Crearize/ai-dev-helm/commit/cb4f456e2766f67187eb22c2fb8af85ccea297bb))

## [3.4.0](https://github.com/Crearize/ai-dev-helm/compare/v3.3.0...v3.4.0) (2026-10-05)


### Added

* **harness:** approve the design once and run strong, small additional tests without asking ([#192](https://github.com/Crearize/ai-dev-helm/issues/192)) ([354993c](https://github.com/Crearize/ai-dev-helm/commit/354993c50dea404e89bcd74bc5a227c0d6ef1450))


### Fixed

* **harness:** open the order-B PR as an ordinary PR, not a draft ([#195](https://github.com/Crearize/ai-dev-helm/issues/195)) ([12fe3df](https://github.com/Crearize/ai-dev-helm/commit/12fe3df908e10fb5cbf86f558038b934642cf2d3))
* **hooks:** reach the hook body without git in the Claude wrapper and harden review-budget ([#190](https://github.com/Crearize/ai-dev-helm/issues/190)) ([9f593c0](https://github.com/Crearize/ai-dev-helm/commit/9f593c0f1c890160171cd92876bfd44ae4a31b27))
* **stacks:** ship a backend review guide for nextjs-react ([#191](https://github.com/Crearize/ai-dev-helm/issues/191)) ([ff4a225](https://github.com/Crearize/ai-dev-helm/commit/ff4a22552383934d3afd72c7c71826601d386bb6))

## [3.3.0](https://github.com/Crearize/ai-dev-helm/compare/v3.2.1...v3.3.0) (2026-10-03)


### Migration

* Java projects: add `mutationBasePackage=<base package>` to `gradle.properties` before re-running init (the PIT target package is no longer edited in place).
* Re-running init no longer overwrites adopter-edited rules, review guides or lint configs; it writes `<file>.ai-dev-helm-new` next to them, and the harness-upgrade procedure has the AI merge and remove them.

### Added

* **init:** non-interactive mode, harness-owned vs adopter-editable re-init ([#183](https://github.com/Crearize/ai-dev-helm/issues/183)) ([c978153](https://github.com/Crearize/ai-dev-helm/commit/c978153ae40ef3c7244beaa01019a13ff47947b6)), closes [#165](https://github.com/Crearize/ai-dev-helm/issues/165) [#133](https://github.com/Crearize/ai-dev-helm/issues/133)
* **security:** web app baseline rules, review viewpoints and dependency audit ([#177](https://github.com/Crearize/ai-dev-helm/issues/177)) ([f66025f](https://github.com/Crearize/ai-dev-helm/commit/f66025f90f8c8cc94e5a6583dcd6a56ec2d0cc00)), closes [#168](https://github.com/Crearize/ai-dev-helm/issues/168)
* **skills:** sync superpowers 6.4.2 via owned overlays ([#178](https://github.com/Crearize/ai-dev-helm/issues/178)) ([152ab55](https://github.com/Crearize/ai-dev-helm/commit/152ab55a083485d8ffe397601e41e272c7e6f778)), closes [#165](https://github.com/Crearize/ai-dev-helm/issues/165)


### Fixed

* **cli:** link-skills, inventory warnings, hook-selftest and path fixes ([#185](https://github.com/Crearize/ai-dev-helm/issues/185)) ([c1d83f9](https://github.com/Crearize/ai-dev-helm/commit/c1d83f90663580a17ee3f4807ecd0606cf468da0)), closes [#165](https://github.com/Crearize/ai-dev-helm/issues/165) [#138](https://github.com/Crearize/ai-dev-helm/issues/138)
* **mutation:** Java 25 PIT setup, per-stack lint rules and Stryker defaults ([#182](https://github.com/Crearize/ai-dev-helm/issues/182)) ([d24cdfa](https://github.com/Crearize/ai-dev-helm/commit/d24cdfacd9d47c63910ae3b2cb400d54115afbbb)), closes [#167](https://github.com/Crearize/ai-dev-helm/issues/167)
* **quality-gate:** bind the flag to what trunk receives and cover the PowerShell tool ([#187](https://github.com/Crearize/ai-dev-helm/issues/187)) ([6079df3](https://github.com/Crearize/ai-dev-helm/commit/6079df3d8d1ee5c830d7d190aab0a04df95a4535)), closes [#162](https://github.com/Crearize/ai-dev-helm/issues/162) [#163](https://github.com/Crearize/ai-dev-helm/issues/163)
* **quality-gate:** simplify the gate and allow everyday commands ([#181](https://github.com/Crearize/ai-dev-helm/issues/181)) ([244d3de](https://github.com/Crearize/ai-dev-helm/commit/244d3de98541d93d9c3860a17178a62c8494833f)), closes [#162](https://github.com/Crearize/ai-dev-helm/issues/162)
* **review-budget:** AI-run extend, stale-lock recovery and fewer false denials ([#180](https://github.com/Crearize/ai-dev-helm/issues/180)) ([6afeb9a](https://github.com/Crearize/ai-dev-helm/commit/6afeb9abef9032951a9ef166c48d12ae93516419)), closes [#161](https://github.com/Crearize/ai-dev-helm/issues/161)


### Documentation

* **harness:** model policy, Design Gate exemptions and owner-approval scope ([#184](https://github.com/Crearize/ai-dev-helm/issues/184)) ([f04ef4c](https://github.com/Crearize/ai-dev-helm/commit/f04ef4c864b7f93b18ae565e084ad5a4d7ea6cb9)), closes [#164](https://github.com/Crearize/ai-dev-helm/issues/164)
* **skills:** references, Windows shell guide and disciplines from incidents ([#186](https://github.com/Crearize/ai-dev-helm/issues/186)) ([da0a26e](https://github.com/Crearize/ai-dev-helm/commit/da0a26e7e22ea8e846027f3572a1fe397182d34e)), closes [#166](https://github.com/Crearize/ai-dev-helm/issues/166) [#145](https://github.com/Crearize/ai-dev-helm/issues/145) [#146](https://github.com/Crearize/ai-dev-helm/issues/146) [#147](https://github.com/Crearize/ai-dev-helm/issues/147) [#148](https://github.com/Crearize/ai-dev-helm/issues/148)

## [3.2.1](https://github.com/Crearize/ai-dev-helm/compare/v3.2.0...v3.2.1) (2026-10-03)


### Fixed

* **lint:** catch fully-qualified SuppressWarnings ([#171](https://github.com/Crearize/ai-dev-helm/issues/171)) ([11fdfa8](https://github.com/Crearize/ai-dev-helm/commit/11fdfa81235e85010842d1f8c9eb8b16116ef834)), closes [#160](https://github.com/Crearize/ai-dev-helm/issues/160)
* **mutation:** confine deletes to real paths without following links ([#172](https://github.com/Crearize/ai-dev-helm/issues/172)) ([8c413e7](https://github.com/Crearize/ai-dev-helm/commit/8c413e7d3066e4383f7157d6ed6fb3ef29c122e2)), closes [#159](https://github.com/Crearize/ai-dev-helm/issues/159)
* **mutation:** delete PIT reports all-or-nothing and match directories exactly ([#174](https://github.com/Crearize/ai-dev-helm/issues/174)) ([1b00afe](https://github.com/Crearize/ai-dev-helm/commit/1b00afee559325aac0d43a4a81f141c705418b24)), closes [#159](https://github.com/Crearize/ai-dev-helm/issues/159)
* **quality-gate:** judge gated commands in the repository they run in ([#173](https://github.com/Crearize/ai-dev-helm/issues/173)) ([0a94e22](https://github.com/Crearize/ai-dev-helm/commit/0a94e22bb46d8ef22512fc938406eb8748061072)), closes [#158](https://github.com/Crearize/ai-dev-helm/issues/158)
* **runtime:** Codex hook-trust diagnostics and encoded PowerShell gating ([#176](https://github.com/Crearize/ai-dev-helm/issues/176)) ([5cd59c4](https://github.com/Crearize/ai-dev-helm/commit/5cd59c46eed22442a4ed4e87c21a9c0901f03d8a)), closes [#164](https://github.com/Crearize/ai-dev-helm/issues/164)


### CI

* add OS matrix test workflow ([#169](https://github.com/Crearize/ai-dev-helm/issues/169)) ([db689ee](https://github.com/Crearize/ai-dev-helm/commit/db689eead50c753644a1d2b151edfe0ec063ba3d))

## [3.2.0](https://github.com/Crearize/ai-dev-helm/compare/v3.1.0...v3.2.0) (2026-10-01)


### Added

* **harness:** require design review before implementation and rebuild model table ([#153](https://github.com/Crearize/ai-dev-helm/issues/153)) ([#154](https://github.com/Crearize/ai-dev-helm/issues/154)) ([1d6843f](https://github.com/Crearize/ai-dev-helm/commit/1d6843f8ee03d8243afbb89196b1914723a2ec7d))
* **harness:** 見た目・編集判断を要する制作のモデル行を追加し、制作時デザインレビューを最終品質レビューに含める ([#156](https://github.com/Crearize/ai-dev-helm/issues/156)) ([#157](https://github.com/Crearize/ai-dev-helm/issues/157)) ([71e0f1e](https://github.com/Crearize/ai-dev-helm/commit/71e0f1ec9c2ec23b13e858445b3999a5f9413cf9))

## [3.1.0](https://github.com/Crearize/ai-dev-helm/compare/v3.0.1...v3.1.0) (2026-09-06)


### Added

* **harness:** simplify execution policy and add migration diagnostics ([#149](https://github.com/Crearize/ai-dev-helm/issues/149)) ([e567eca](https://github.com/Crearize/ai-dev-helm/commit/e567eca13a692dabb89787ebc2cb7b4ebde4a03e))

## [3.0.1](https://github.com/Crearize/ai-dev-helm/compare/v3.0.0...v3.0.1) (2026-09-05)


### Fixed

* **quality-context:** preserve POSIX diff header separators ([a7a50b5](https://github.com/Crearize/ai-dev-helm/commit/a7a50b5b9fe39d005befa2e2dce2a67ada706016))
* **quality-context:** preserve POSIX diff header separators ([e1dc70d](https://github.com/Crearize/ai-dev-helm/commit/e1dc70d64519400e08f85398cb48d6172257c081))

## [3.0.0](https://github.com/Crearize/ai-dev-helm/compare/v2.2.0...v3.0.0) (2026-09-05)


### ⚠ BREAKING CHANGES

* **quality-check:** the `personas` / `findings[].source` vocabulary of .quality-check-report.json changes to the six roster role names, and the "Multi-Persona Review" section of the synced CLAUDE.md / AGENTS.md / .cursorrules is replaced by "Review Roster (quality-check Step 4)". Consumer projects must re-sync the harness; old reports remain readable via the schema migration notes.

### Added

* **harness:** add model-routed agents and shared review-only budgets ([788aabe](https://github.com/Crearize/ai-dev-helm/commit/788aabeb2b7d733e0291998129610fd3cb29f89e))
* **quality-check:** replace the 6-role parallel review with a review roster ([#131](https://github.com/Crearize/ai-dev-helm/issues/131)) ([1656c73](https://github.com/Crearize/ai-dev-helm/commit/1656c73c9ede23e4cdf89da466fa84f77d5f0268))

## [2.2.0](https://github.com/Crearize/ai-dev-helm/compare/v2.1.0...v2.2.0) (2026-09-04)


### Added

* **templates:** batch design confirmation into one question round and one whole-design approval ([#128](https://github.com/Crearize/ai-dev-helm/issues/128)) ([25be8e2](https://github.com/Crearize/ai-dev-helm/commit/25be8e26218557e1e4ecd493c613848818bac04f))
* **templates:** 設計確認を一括化 — 質問 1 通・設計承認 1 回、test-recommendation / lint-scaffolding の提示も 1 往復に ([#128](https://github.com/Crearize/ai-dev-helm/issues/128)) ([f8a62eb](https://github.com/Crearize/ai-dev-helm/commit/f8a62ebb12091c4046703090be957ee3a13fa8e9))


### Documentation

* **policy:** make batched design confirmation the §1.0 norm and list it as an override of the brainstorming skill ([#128](https://github.com/Crearize/ai-dev-helm/issues/128)) ([1c24685](https://github.com/Crearize/ai-dev-helm/commit/1c2468535aaa1b062631d766b944af2e9165baaa))
* **skills:** present test-recommendation proposals and lint-scaffolding adoption in one round trip ([#128](https://github.com/Crearize/ai-dev-helm/issues/128)) ([4193f41](https://github.com/Crearize/ai-dev-helm/commit/4193f41e2e5e190661f0997e353d6768bb588755))

## [2.1.0](https://github.com/Crearize/ai-dev-helm/compare/v2.0.0...v2.1.0) (2026-09-03)


### Added

* **mutation:** fall back to a local main / master base ref when no remote-tracking ref exists ([#113](https://github.com/Crearize/ai-dev-helm/issues/113)) ([ac86ae3](https://github.com/Crearize/ai-dev-helm/commit/ac86ae3c297d5a449aeb0b6c7def10e751479aba))
* **mutation:** opt-in incremental for diff-scoped re-measurement, cache guarded by scope containment ([#92](https://github.com/Crearize/ai-dev-helm/issues/92)) ([513c878](https://github.com/Crearize/ai-dev-helm/commit/513c878fa1c9d5a41415fd9579f95379f5f8de19))


### Fixed

* **init:** ignore reports/mutation/ at any depth so workspace packages are covered ([#99](https://github.com/Crearize/ai-dev-helm/issues/99)) ([31d9626](https://github.com/Crearize/ai-dev-helm/commit/31d9626481e5c35972078c0e57b212193ee6d68b))
* **mutation:** confine the stale-report removal to a file inside the run directory after quality-check cycle 2 ([#92](https://github.com/Crearize/ai-dev-helm/issues/92) [#95](https://github.com/Crearize/ai-dev-helm/issues/95) [#97](https://github.com/Crearize/ai-dev-helm/issues/97) [#99](https://github.com/Crearize/ai-dev-helm/issues/99) [#113](https://github.com/Crearize/ai-dev-helm/issues/113)) ([0ed7cc0](https://github.com/Crearize/ai-dev-helm/commit/0ed7cc0769726a5b158ea17fa846c2e5778653a0))
* **mutation:** delete the stale PIT report before every diff run so an empty result is never a leftover ([#95](https://github.com/Crearize/ai-dev-helm/issues/95)) ([8f12567](https://github.com/Crearize/ai-dev-helm/commit/8f12567923db98ad37f1296e7b0c19d355ecfa85))
* **mutation:** fail loudly on a "!"-prefixed root-level path instead of emitting a negation entry ([#97](https://github.com/Crearize/ai-dev-helm/issues/97)) ([bac2128](https://github.com/Crearize/ai-dev-helm/commit/bac2128bd499bbc7129f6672f0132995f771f0c7))
* **mutation:** fall back to a cache-less run when the diff cache cannot be removed, and keep HEAD out of the gate's base-ref advice ([#92](https://github.com/Crearize/ai-dev-helm/issues/92) [#97](https://github.com/Crearize/ai-dev-helm/issues/97) [#113](https://github.com/Crearize/ai-dev-helm/issues/113)) ([c56a2c7](https://github.com/Crearize/ai-dev-helm/commit/c56a2c79c86131c442d2f422400ca90a558b6cf9))
* **mutation:** harden the diff cache guard, base-ref fallback and PIT clean-up after quality-check cycle 1 ([#92](https://github.com/Crearize/ai-dev-helm/issues/92) [#95](https://github.com/Crearize/ai-dev-helm/issues/95) [#97](https://github.com/Crearize/ai-dev-helm/issues/97) [#99](https://github.com/Crearize/ai-dev-helm/issues/99) [#113](https://github.com/Crearize/ai-dev-helm/issues/113)) ([91560aa](https://github.com/Crearize/ai-dev-helm/commit/91560aaaf6e9fd1ce5829852d224e87de557321b))
* **mutation:** incremental diff cache, PIT stale report, root-level "!" guard, **/reports/mutation/ ignore and base-ref fallback ([#92](https://github.com/Crearize/ai-dev-helm/issues/92) [#95](https://github.com/Crearize/ai-dev-helm/issues/95) [#97](https://github.com/Crearize/ai-dev-helm/issues/97) [#99](https://github.com/Crearize/ai-dev-helm/issues/99) [#113](https://github.com/Crearize/ai-dev-helm/issues/113)) ([44affdd](https://github.com/Crearize/ai-dev-helm/commit/44affdd45f5e7f0179484b0115730d9214487036))


### Changed

* **mutation:** lint-clean changed-ranges.mjs - no empty catch, Number.parseInt, optional chain ([#113](https://github.com/Crearize/ai-dev-helm/issues/113)) ([ff42b1f](https://github.com/Crearize/ai-dev-helm/commit/ff42b1f57c76caa9679b0ea327f0ae626ec670a3))


### Documentation

* **mutation:** close cycle-1 review findings - multi-module empty scope covers zero-mutant modules, monorepo minimatch site, ledger naming, re-measurement terminal rule ([ed21378](https://github.com/Crearize/ai-dev-helm/commit/ed21378b780f64efbd6689438f699a2c8310f270))
* **mutation:** close cycle-2 review findings - shared __BASE_PACKAGE__ for multi-module PIT, conditional TS7 second step, aggregated raw score ([2820956](https://github.com/Crearize/ai-dev-helm/commit/28209569e513967ca9da1fd26ee75b24e2af621c))
* **mutation:** cycle-3 low findings - mutants_total excludes the out-of-count set, TS7 condition covers `references`, guard rail links the shared __BASE_PACKAGE__ ([4f216b0](https://github.com/Crearize/ai-dev-helm/commit/4f216b048598c536f81752935ad7cea2a2a213c0))
* **mutation:** environment notes, Windows base ref, PIT multi-module empty scope, triage rules ([#91](https://github.com/Crearize/ai-dev-helm/issues/91) [#94](https://github.com/Crearize/ai-dev-helm/issues/94) [#95](https://github.com/Crearize/ai-dev-helm/issues/95) [#100](https://github.com/Crearize/ai-dev-helm/issues/100) [#114](https://github.com/Crearize/ai-dev-helm/issues/114)) ([3963e34](https://github.com/Crearize/ai-dev-helm/commit/3963e34cba42f4a4ba43ceddba265569fd1f9011))
* **mutation:** low-severity follow-ups from quality-check cycle 4 ([#92](https://github.com/Crearize/ai-dev-helm/issues/92) [#113](https://github.com/Crearize/ai-dev-helm/issues/113)) ([f6b4350](https://github.com/Crearize/ai-dev-helm/commit/f6b43507543cb82a012a36569d205c56ddbfe410))
* **mutation:** ミューテーション資産の環境注記・Windows 手順・PIT マルチモジュール・トリアージ規律（[#91](https://github.com/Crearize/ai-dev-helm/issues/91) [#94](https://github.com/Crearize/ai-dev-helm/issues/94) [#95](https://github.com/Crearize/ai-dev-helm/issues/95)-1 [#100](https://github.com/Crearize/ai-dev-helm/issues/100) [#114](https://github.com/Crearize/ai-dev-helm/issues/114)） ([ddb7f41](https://github.com/Crearize/ai-dev-helm/commit/ddb7f411e2f32197d0fe30adfe4981648305603d))

## [2.0.0](https://github.com/Crearize/ai-dev-helm/compare/v1.12.0...v2.0.0) (2026-09-03)


### ⚠ BREAKING CHANGES

* **hooks:** replace the quality gate with a static classifier (main push/merge only)
* **policy:** quality-check のミューテーション/E2E は提案ベース（test-recommendation スキル）に移行し、上書きキーは mutation_budget_minutes のみになりました。1.12.x からの移行手順: (1) npx ai-dev-helm init を再実行する（新スキル・台帳雛形・改訂文書が配置される。台帳は copy-if-missing で既存を上書きしない）(2) ハーネス設定ファイルの Quality Gate Overrides から mutation_threshold_high / mutation_threshold_medium / mutation_mode_medium の宣言を削除する（認識されなくなった）(3) .quality-check-report.json を読む自作ツールは e2e_result/e2e_issues → e2e オブジェクト、mutation.mode/score/threshold 廃止に追従する。詳細は README「1.12.x からの移行」を参照。

### Added

* **hooks:** replace the quality gate with a static classifier (main push/merge only) ([b58c531](https://github.com/Crearize/ai-dev-helm/commit/b58c53100deb37eddb79ad2b502d392606c04b2e))
* **implementation-report:** follow new mutation/e2e report fields ([fb0feee](https://github.com/Crearize/ai-dev-helm/commit/fb0feee1c46dcd2b897e66c72234d9271ca0877c))
* **init:** seed test-recommendation ledger (copy-if-missing) ([0eb3908](https://github.com/Crearize/ai-dev-helm/commit/0eb39085b4f61595bd9c788de644d7b54847b82b))
* **lint:** checkstyle line-level suppression with ast-grep guards, suppression checklist, ast-grep sandbox procedure ([#117](https://github.com/Crearize/ai-dev-helm/issues/117) [#118](https://github.com/Crearize/ai-dev-helm/issues/118) [#103](https://github.com/Crearize/ai-dev-helm/issues/103)) ([77f8b74](https://github.com/Crearize/ai-dev-helm/commit/77f8b74872cdee61d59aeb1b957ed8c67171920e))
* **policy:** drop mutation gate-mode/threshold override keys ([a573993](https://github.com/Crearize/ai-dev-helm/commit/a573993a94dd093e04bd5f1eefaa8ee89e47cb2a))
* **policy:** replace mutation/E2E gates with propose-then-decide, single completion-criteria source ([a9a0a92](https://github.com/Crearize/ai-dev-helm/commit/a9a0a92c94c35475b0a7a947bdf83d1465ea8fe4))
* propose-then-decide additional tests (test-recommendation) and lightweight quality-check ([c466ed9](https://github.com/Crearize/ai-dev-helm/commit/c466ed9f392dd48eae84506add35df3c9c640d5a))
* **quality-check:** move mutation/E2E to propose-then-decide Step 5, verification-review cycles ([768aec1](https://github.com/Crearize/ai-dev-helm/commit/768aec19a79ec2aa17a7c4ae44dd7961ce394d82))
* **schema:** recommendation/user_decision fields, e2e object, drop gate-mode keys ([6e63595](https://github.com/Crearize/ai-dev-helm/commit/6e63595295ac6eb93435b7ec02c0c681d53a406c))
* **skills:** add test-recommendation skill (propose-then-decide additional tests) ([26d9acb](https://github.com/Crearize/ai-dev-helm/commit/26d9acb5f2e1868cce681911dbdbe3d7bf48248a))
* **templates:** additional-test proposal flow, single-key overrides, platform-constraint rule ([#98](https://github.com/Crearize/ai-dev-helm/issues/98) [#101](https://github.com/Crearize/ai-dev-helm/issues/101)) ([4efe1d6](https://github.com/Crearize/ai-dev-helm/commit/4efe1d6279770d1ad88d1c70296be09d49b74033))
* ハーネスを設計思想に揃え、quality-gate hook を main 直接 push / マージ禁止の静的分類器に置換（[#90](https://github.com/Crearize/ai-dev-helm/issues/90) ほか 15 Issue） ([56c3705](https://github.com/Crearize/ai-dev-helm/commit/56c37054e079896a41ae06746fe9b0efc4bcab42))


### Fixed

* **codex:** move hook events under top-level hooks key, migrate legacy files (closes [#112](https://github.com/Crearize/ai-dev-helm/issues/112)) ([9e28e4b](https://github.com/Crearize/ai-dev-helm/commit/9e28e4b3e73c80efa1c810979490bfa8e9af2b31))
* **docs:** close remaining review findings - ownership split, schema semantics, migration notes ([9752f34](https://github.com/Crearize/ai-dev-helm/commit/9752f3471eac18197297c319cec7aa8e16a49ae7))
* **docs:** cycle-3 verification fixes - E2E block kept absolute, conditional-skip sync, dismissed permanence, hook-enforcement caveats ([1eaf6e8](https://github.com/Crearize/ai-dev-helm/commit/1eaf6e894eba1461709aa68c3c349d9b37766830))
* **docs:** final low-priority review polish - prompt template scope, E2E loop re-cap, date-granularity tiebreak ([fd7afea](https://github.com/Crearize/ai-dev-helm/commit/fd7afeab71dc4c0e9423167dd252cb3c8e8d562c))
* **hooks:** block expansion in command/subcommand words, fold line continuations in the long-command fallback (quality-check cycle 2, round 4) ([27dcc26](https://github.com/Crearize/ai-dev-helm/commit/27dcc26b2dca4272ee61a5a159d9021996bb8581))
* **hooks:** close redirect/bundled-flag/HEAD-refspec/newline-mover gaps, trunk-aware sync forms, classify budget (quality-check cycle 1) ([46e2932](https://github.com/Crearize/ai-dev-helm/commit/46e29328466484989452e25c586b44e1122d394d))
* **hooks:** quote-stripped gate-word fallback, invocation budget, revert/am/bisect movers (quality-check cycle 2, round 3) ([a429e09](https://github.com/Crearize/ai-dev-helm/commit/a429e09d7c23b85e5560f4128551c292eaa1f29f))
* **hooks:** read command substitutions as part of the word so gh api pulls/$(...)/merge is a candidate (quality-check cycle 5) ([4f4ca48](https://github.com/Crearize/ai-dev-helm/commit/4f4ca48ead9128dbf817d97bc255410d8b7d3717))
* **hooks:** read command substitutions inside double quotes (cycle-5 M27) ([259d2e8](https://github.com/Crearize/ai-dev-helm/commit/259d2e89f893161143da80ed659781e69223178d))
* **hooks:** read double-quoted command substitutions across newlines (cycle-5 M28) ([0132ed4](https://github.com/Crearize/ai-dev-helm/commit/0132ed4bb52c039c2b6272401d7d1b3a485a797b))
* **hooks:** treat pulls/&lt;expansion&gt;/merge as a gh api candidate; header wording for stash mover and gh carve-out (quality-check cycle 5) ([b27bd01](https://github.com/Crearize/ai-dev-helm/commit/b27bd018c2425140f9a276e7d715c9972a1d014f))
* **init:** accept quoted hook paths with spaces, refresh matcher docs (quality-check cycle 2, round 3) ([b84e6f4](https://github.com/Crearize/ai-dev-helm/commit/b84e6f43995c728b0df101f8acd7f68a7eb4a67b))
* **init:** harden ledger seeding, restructure ledger template per review ([b0f3157](https://github.com/Crearize/ai-dev-helm/commit/b0f3157ece7c5de2a8804984fd2e0eb7f8d3b1b9))
* **init:** migrate only hook-event-shaped arrays in legacy hooks.json ([#112](https://github.com/Crearize/ai-dev-helm/issues/112)) ([32f5e9c](https://github.com/Crearize/ai-dev-helm/commit/32f5e9cb10f2dfb8fbc8567097e01c26ff17d376))
* **init:** repair the Claude Code quality-gate registration on re-init ([f4dc0d9](https://github.com/Crearize/ai-dev-helm/commit/f4dc0d920574faf0ceeaa72ddfa44078e39f9e07))
* **init:** share template registration, action-required on unreadable template, anchored gate-command detection (quality-check cycle 2) ([ddacbb2](https://github.com/Crearize/ai-dev-helm/commit/ddacbb2f2eb7eab259ec63c9b9d6d7b4af230946))
* **init:** stricter gate-registration detection, codex parity, action-required warnings (quality-check cycle 1) ([a99180e](https://github.com/Crearize/ai-dev-helm/commit/a99180ea6036c7553502a06b114fbcf205d3088b))
* **init:** tighten quoted gate-path detection, treat "*" matcher as Bash (quality-check cycle 2, round 4) ([bdc7a85](https://github.com/Crearize/ai-dev-helm/commit/bdc7a859ff6359c297429560111ab62ce86f31cb))
* **lint:** cover empty package segments in fully-qualified suppress values (quality-check cycle 2, round 3) ([5433b55](https://github.com/Crearize/ai-dev-helm/commit/5433b55a6fb1ab4668f1d4891ab839c5597b7185))
* **lint:** detect fully-qualified suppress values, correct the case-sensitivity note for "all" (quality-check cycle 2) ([5599362](https://github.com/Crearize/ai-dev-helm/commit/55993623a8de53dffb33ee3d01940223936f4c0a))
* **lint:** scope the suppress-warnings guard to checkstyle values, cover enum constants, pin module enumeration (quality-check cycle 1) ([766e631](https://github.com/Crearize/ai-dev-helm/commit/766e631ded1abc2d21bc8efd06a418f9fb1e4c31))
* **skills:** close review findings - loop caps, commit ordering, out_of_scope, control-plane, verification-review guards ([4672429](https://github.com/Crearize/ai-dev-helm/commit/46724292fbd5cfc8e253d8e10d4ba2ac9754ff2d))


### Changed

* **hooks:** scope the gate to accidental operations - drop the positional expansion rule, document deliberate evasion as out of scope ([e0571ca](https://github.com/Crearize/ai-dev-helm/commit/e0571ca8713368ed73b69d042623ab9334ccdd66))


### Documentation

* align gate docs with the classifier, persona naming, docs-only persona rule, worktree procedure (quality-check cycle 1) ([a858a1d](https://github.com/Crearize/ai-dev-helm/commit/a858a1ddf27786249e6cf41cd8204a2808627dea))
* align README and remaining references with the propose-then-decide model ([1f392cb](https://github.com/Crearize/ai-dev-helm/commit/1f392cb01c9f84fe30bf9c8c46151a806bf3d933))
* close the gate-contract drift (mover set, 64 KB rule, worktree scope, rules/prompts control plane) and cycle-2 doc findings ([27cb6cd](https://github.com/Crearize/ai-dev-helm/commit/27cb6cdade69dbeb13c025a7e033eb9d044b7471))
* expansion position rule, word-count budget wording, codex README gaps, schema id/notes (quality-check cycle 2, round 4) ([eefef2c](https://github.com/Crearize/ai-dev-helm/commit/eefef2c2cb571c68099815ed0515d3079714a557))
* expansion-bearing refspecs are candidates on any branch; gh api pulls/&lt;expansion&gt;/merge; carve-out spellings (quality-check cycle 5) ([dc1dd66](https://github.com/Crearize/ai-dev-helm/commit/dc1dd66ffba9fb23cd0413ba4edff687634b2e87))
* fallback expansion set and line-continuation folding in the classification-budget rule (quality-check cycle 2, round 4) ([e2fdf95](https://github.com/Crearize/ai-dev-helm/commit/e2fdf958176912c588d32be95eb4a021ddc7ccf3))
* hard-flag blocks apply to candidate lines only; feature-push exception for expansion refspecs (quality-check cycle 5) ([27c01ed](https://github.com/Crearize/ai-dev-helm/commit/27c01eda1ba74ab026b018c23cd3fce643b2c93a))
* note that substitution bodies in redirection targets still count ([9530a06](https://github.com/Crearize/ai-dev-helm/commit/9530a06df0bb987eeb86eaa7c53d74dcd464eba5))
* **policy:** codify the harness philosophy, mechanical-first cycles, persona applicability, model tiers ([#122](https://github.com/Crearize/ai-dev-helm/issues/122)) ([1579c9f](https://github.com/Crearize/ai-dev-helm/commit/1579c9f03db09ead8c6551cc89ecd32d03573229))
* qualify unconditional-block scope in codex README, exclude redirection targets from expansion wording ([c2929be](https://github.com/Crearize/ai-dev-helm/commit/c2929be761c2b72676a2755c5d611c966156038e))
* **quality-check:** mechanical-first cycles, persona applicability table, structural stagnation, interruption resume, E2E port precheck ([#119](https://github.com/Crearize/ai-dev-helm/issues/119) [#120](https://github.com/Crearize/ai-dev-helm/issues/120) [#121](https://github.com/Crearize/ai-dev-helm/issues/121)) ([aaca0ca](https://github.com/Crearize/ai-dev-helm/commit/aaca0cae8fecab3ad8f1051f13275c05ae7f35a1))
* **quality-check:** self-improvement from cycle 1-2 rework - dedicated temp dirs, requirement-first fix specs, two-input performance acceptance ([af06f9a](https://github.com/Crearize/ai-dev-helm/commit/af06f9ab9575ebd33bc78f1051a70674c1030653))
* **readme:** drop the stale [#90](https://github.com/Crearize/ai-dev-helm/issues/90) over-detection note from the migration section ([e11a9ba](https://github.com/Crearize/ai-dev-helm/commit/e11a9baf749fca41c060fa020a8ad9719ddd884c))
* state the gate threat model (accidental operations only), drop the positional expansion rule from the contract ([543073b](https://github.com/Crearize/ai-dev-helm/commit/543073b65f59b28d4db53e3bea8b6bd0ef16dec2))
* sync gate contract with round-3 hook changes (movers, reverse refspec, classification budget) ([03e5553](https://github.com/Crearize/ai-dev-helm/commit/03e5553f6d6a088fa892bb2feef1e6125b462fb5))
* **templates:** philosophy summary, model tiers, merge gate rewrite, persona applicability ([#120](https://github.com/Crearize/ai-dev-helm/issues/120) [#122](https://github.com/Crearize/ai-dev-helm/issues/122)) ([448d963](https://github.com/Crearize/ai-dev-helm/commit/448d9635c12334c3f963cd79978c090dbc8d4bf5))

## [1.12.0](https://github.com/Crearize/ai-dev-helm/compare/v1.11.0...v1.12.0) (2026-08-25)


### Added

* **quality-check:** single outer cycle and Medium mutation gate by default ([9068354](https://github.com/Crearize/ai-dev-helm/commit/9068354e62237089eeb86ed5c3c2972ad15c1a28))
* **quality-check:** single outer cycle and Medium mutation gate by default ([5bc1b69](https://github.com/Crearize/ai-dev-helm/commit/5bc1b69457e4e35e9fcb8e58d6992a7ed1088ae9))

## [1.11.0](https://github.com/Crearize/ai-dev-helm/compare/v1.10.2...v1.11.0) (2026-08-25)


### Added

* lighten the mutation gate - advisory Medium, triage pass criteria, changed-line diff scope (closes [#85](https://github.com/Crearize/ai-dev-helm/issues/85)) ([00f5d7c](https://github.com/Crearize/ai-dev-helm/commit/00f5d7c796484d6ce2a9a7b534ca7a70f8938269))
* ミューテーションゲートの軽量化 — Medium advisory・トリアージ型通過条件・変更行スコープ (closes [#85](https://github.com/Crearize/ai-dev-helm/issues/85)) ([2a84335](https://github.com/Crearize/ai-dev-helm/commit/2a84335b61a0ddeea55c3eb9a05a0ea185a2dcf9))


### Changed

* **ミューテーションゲートの既定値を変更**（quality-policy §2 / §5）: Medium リスクは `advisory`（実行して生存台帳を記録し Step 4 の QA ペルソナへ渡すのみ・ブロックしない）が既定になり、従来どおりブロックさせるには `mutation_mode_medium: gate` を宣言する。High の閾値は 80 → 70（トリアージ後の調整後スコアに適用）、是正ループ上限は 5 → 2。Stryker の既定ミュータント種別は lean セット（非振る舞い系を除外・`ignoreStatic` 有効）、PIT は `DEFAULTS` に固定
* **1.10.x からの移行手順**: ① `ai-dev-helm init` を再実行する（ポリシー文書・スキル・**quality-gate hook**・`lint/mutation/` 資産が更新される。旧 hook は新しい上書き鍵 `mutation_mode_medium` の変更を免除判定で認識しないため、hook の更新は必須） ② `lint-scaffolding` Step 3-3 を再実行し、`mutation:full` / `mutation:diff`（Java は `mutationFull` / `mutationDiff`）を新しい配線に差し替える — 旧 `mutation:diff`（`stryker run --incremental --since=origin/main`）は StrykerJS に `--since` が存在せず動作しない。あわせて `minimatch` をプロダクトの devDependency に追加する ③ `.gitignore` に `reports/mutation/` と `.stryker-tmp/` が入っていることを確認する（init 再実行で自動追加される）


### Fixed

* **mutation:** harden the diff scope and align docs after merge-gate review ([#86](https://github.com/Crearize/ai-dev-helm/issues/86)) ([2e8fa23](https://github.com/Crearize/ai-dev-helm/commit/2e8fa23f1385efb7791b30361e0ae758b9b39a7a))

## [1.10.2](https://github.com/Crearize/ai-dev-helm/compare/v1.10.1...v1.10.2) (2026-08-20)


### Fixed

* **superpowers:** sync skills v6.2.0 → v6.3.0 ([b7f163a](https://github.com/Crearize/ai-dev-helm/commit/b7f163aa1993dfb735304265fafccb26f620add6))

## [1.10.1](https://github.com/Crearize/ai-dev-helm/compare/v1.10.0...v1.10.1) (2026-08-20)


### Fixed

* **ci:** use legacy-peer-deps so npm ci resolves eslint 10 peers ([68240f1](https://github.com/Crearize/ai-dev-helm/commit/68240f19204b2fb688c6b99233cf71cb2cfd3c1f))
* **ci:** use legacy-peer-deps so npm ci resolves eslint 10 peers ([ef212b7](https://github.com/Crearize/ai-dev-helm/commit/ef212b7622de9bee09b80057c2122eba8fb2ebec))
* **hooks:** close quality-gate bypasses via shell tokenization and widen the control plane ([c81caa3](https://github.com/Crearize/ai-dev-helm/commit/c81caa3b79cd350baae38b62ad8a11ac1bd70bd6))
* **lib:** harden init/merge/CLI file handling ([36bf1ce](https://github.com/Crearize/ai-dev-helm/commit/36bf1ce9bc79d3ee6e6edbf86cc2732319fa0f86))
* quality-gate bypass hardening, lib fixes, and full-content review sync ([4d9761d](https://github.com/Crearize/ai-dev-helm/commit/4d9761de3401392dc9abc3c1e35de1b55fc65436))


### Documentation

* sync README, config guides and project skills with actual behavior ([bc108e5](https://github.com/Crearize/ai-dev-helm/commit/bc108e58114cb8f95176f83b525a1e746e92f723))

## [1.10.0](https://github.com/Crearize/ai-dev-helm/compare/v1.9.1...v1.10.0) (2026-08-20)


### Added

* add test-design skill (oracle-first test planning) ([3af5bb9](https://github.com/Crearize/ai-dev-helm/commit/3af5bb958f6dd1cbea3e73e0305bd5917b04eccf))
* **cli:** add lint subcommand running the cross-cutting linter ([2409b85](https://github.com/Crearize/ai-dev-helm/commit/2409b85877f4ad5232369a9a1178ab394253ccda))
* consolidate quality review into the merge gate, drop per-task reviews ([45620bd](https://github.com/Crearize/ai-dev-helm/commit/45620bd5e27701165c85977a0e68207772ce51e5))
* **hooks:** enforce gate control-plane carve-out in quality-gate hook ([9cf9de6](https://github.com/Crearize/ai-dev-helm/commit/9cf9de688ad6cddea312859787f6bcdb73344b15))
* **init:** distribute pre-built lint assets to product lint/ directory ([43ca73d](https://github.com/Crearize/ai-dev-helm/commit/43ca73dbe92378b9b47e551cd4aecdc90fbf5468))
* **lint:** add commented-code and todo-deadline checks (catalog C8) ([62a6ecf](https://github.com/Crearize/ai-dev-helm/commit/62a6ecfaa6644543384217697c76ec6c835f99c6))
* **lint:** add cross-cutting linter config loader ([2ca6a69](https://github.com/Crearize/ai-dev-helm/commit/2ca6a6927956b7da5b40233dcd0ae43152f9559e))
* **lint:** add import existence check (catalog B3, hallucinated imports) ([115b701](https://github.com/Crearize/ai-dev-helm/commit/115b701ac7eddc9d2cf4e76b241f9a6424c3d4a1))
* **lint:** add java-springboot checkstyle/archunit pre-built assets (execution-verified) ([63f5c16](https://github.com/Crearize/ai-dev-helm/commit/63f5c16b48dad9a7ae3bfef0ddc75838434971d5))
* **lint:** add lint target file collection ([e255a9b](https://github.com/Crearize/ai-dev-helm/commit/e255a9bfca4f86d6dd3c0bcb67bf8f27da823d8d))
* **lint:** add naming and commit message checks (catalog C7) ([1a0d50d](https://github.com/Crearize/ai-dev-helm/commit/1a0d50dd7bbab57ba8d4fa3d11c075623a8951b8))
* **lint:** add nextjs-react pre-built eslint/ast-grep assets ([fbd3c24](https://github.com/Crearize/ai-dev-helm/commit/fbd3c24e024ac2c7b0829f4a488909f12efdd021))
* **lint:** add pre-built generic ast-grep rules with executed fixtures ([05f16b5](https://github.com/Crearize/ai-dev-helm/commit/05f16b5e5dfddd8722e15b2e36b6744bbc0a4199))
* **lint:** add secrets check (catalog B1) ([950be6e](https://github.com/Crearize/ai-dev-helm/commit/950be6e5c7fb029ad410c33401e14051440a005e))
* **mutation:** add pre-built PIT config for java-springboot ([07f899d](https://github.com/Crearize/ai-dev-helm/commit/07f899dd991495d0498d2c847ad13b7903e295c3))
* **mutation:** add pre-built Stryker config for nextjs-react ([441193c](https://github.com/Crearize/ai-dev-helm/commit/441193cc7089a7eccccaa1c2b57cd460bead4760))
* **mutation:** phase 4 - pre-built Stryker/PIT mutation configs ([f082380](https://github.com/Crearize/ai-dev-helm/commit/f082380b3c57fb1313de1f943e95752b50560e99))
* risk-based quality gates, mutation testing, and gate-parameter carve-out (Phase 2) ([e27250e](https://github.com/Crearize/ai-dev-helm/commit/e27250ed7b559316517944875d3fa14d35cc2216))
* **skills:** add lint-scaffolding skill with coverage map ledger ([568ab7e](https://github.com/Crearize/ai-dev-helm/commit/568ab7e224a9e4933ccd1f6827f371d0b0debe36))
* wire risk-based gates, mutation step and falsification review into quality-check ([e1d347c](https://github.com/Crearize/ai-dev-helm/commit/e1d347c161fc79690304f4a4eea059a3656a6176))


### Fixed

* compare override state instead of scanning diff lines in gate-parameter carve-out ([f86b987](https://github.com/Crearize/ai-dev-helm/commit/f86b98733659b21b4cd178972520bff22dc27c9f))
* detect gate-parameter changes regardless of markdown notation ([54ca66e](https://github.com/Crearize/ai-dev-helm/commit/54ca66ecaff9268809a4a542c4c1dae1169c56cd))
* exclude gate-parameter changes from harness-only merge exemption ([31ba0f1](https://github.com/Crearize/ai-dev-helm/commit/31ba0f1e5416b1804dc3497afbf7d853512061a2))
* fail closed on ambiguous duplicate keys and oversized lines ([a924be9](https://github.com/Crearize/ai-dev-helm/commit/a924be98ee32f5b43d329d35bc632b6e134e3680))
* harden gate-parameter carve-out against notation, encoding and path bypasses ([f9aae93](https://github.com/Crearize/ai-dev-helm/commit/f9aae93682806cb6ff0040530ab3a1717e34cae0))
* **hooks:** close case-insensitive, settings.local, kill-switch, and symlink gate bypasses ([fe79628](https://github.com/Crearize/ai-dev-helm/commit/fe796283a34e74d042cd65ec6428602d117f3783))
* **hooks:** invalidate quality flag on post-flag gate control-plane changes ([94c5497](https://github.com/Crearize/ai-dev-helm/commit/94c5497bbc2abd7fb13224f701f146c4d8bfdb14))
* **lint:** add eslint security/react rules and checkstyle security group ([c125c64](https://github.com/Crearize/ai-dev-helm/commit/c125c6410c989e63528e4f23657cb469c660ed7b))
* **lint:** cover tsx/js in ast-grep rules and broaden security detections ([e9ceccc](https://github.com/Crearize/ai-dev-helm/commit/e9cecccf45dfd12e6ae8495b782b6458d91f91c2))
* **lint:** make checks string/markdown/tsconfig aware and close suppression bypasses ([6040eaf](https://github.com/Crearize/ai-dev-helm/commit/6040eafa2bc6ab5efa4cabf4dadca54894b24d33))
* **lint:** run explicitly requested checks even when default-disabled ([774c0a0](https://github.com/Crearize/ai-dev-helm/commit/774c0a074833925fb4f9a574407539bca1a2a40b))
* make override parser honor first-opened context and close remaining evasion paths ([0699192](https://github.com/Crearize/ai-dev-helm/commit/069919200ee0cad6cc575e21463c28b6f37c7d46))
* **mutation:** address merge-gate review findings ([8036d5c](https://github.com/Crearize/ai-dev-helm/commit/8036d5cf7332ae5a6875431d5323e6ef22f35af2))
* **mutation:** pin PIT core version and use classpath file in shipped config ([21b58e6](https://github.com/Crearize/ai-dev-helm/commit/21b58e618686c322eb92f0c308b690ee6d5d4ae0))
* scope Step 2 command table to static checks so area-table commands still run ([88338e9](https://github.com/Crearize/ai-dev-helm/commit/88338e96715df8d153bdbda4aabb7e4ae7de7ae9))
* **test:** restore CRLF endings in secrets crlf fixture after history rewrite ([2d46873](https://github.com/Crearize/ai-dev-helm/commit/2d468731f8772fd9c1cb750cd8ceea186ab208d0))


### Changed

* **rules:** condense rule docs covered by pre-built lint assets ([2d52fd0](https://github.com/Crearize/ai-dev-helm/commit/2d52fd0b7981c3cb053771182d053a74480053dc))


### Documentation

* add AI Quality Policy (risk levels, gates, loop protection) ([d7ff8ee](https://github.com/Crearize/ai-dev-helm/commit/d7ff8eeeb39d63be453fbcd81a33a299186c0c2d))
* add development-process loop protection and update templates ([dd9828b](https://github.com/Crearize/ai-dev-helm/commit/dd9828b92f209faa7e46215003f88b6e88de2f51))
* add risk_level, mutation, lint_cycles fields to report schema ([ac38a0f](https://github.com/Crearize/ai-dev-helm/commit/ac38a0f1270deda868f62bbfebe17e1a268424be))
* add static check standard catalog (25 categories) ([f16c059](https://github.com/Crearize/ai-dev-helm/commit/f16c05928cb9b44efce0e3f3ca54de49875b424c))
* align docs and templates with phase 3 lint foundation ([8cb8a35](https://github.com/Crearize/ai-dev-helm/commit/8cb8a35f982e7813042f50629fbc7471ca1b8c34))
* close CLAUDE.md exemption carve-out and remaining annotation gaps ([9cd257c](https://github.com/Crearize/ai-dev-helm/commit/9cd257c441622af5f64e80d5aa37fdf16cdfd83b))
* close gate-override wiring, override contract and distribution reachability gaps ([1754b14](https://github.com/Crearize/ai-dev-helm/commit/1754b1455984101d38c06babce95e5c7ecf25a36))
* close merge-gate review findings on gate semantics, lifecycle and consumers ([217a948](https://github.com/Crearize/ai-dev-helm/commit/217a948796af415930fefffebea9ea4e4fae1a86))
* close review-consolidation gaps found by reduced merge-gate review ([bc32cb3](https://github.com/Crearize/ai-dev-helm/commit/bc32cb392aeca06e6d0cb5f28f63757c937a6124))
* complete catalog coverage annotations and satellite doc alignment ([e6cdddb](https://github.com/Crearize/ai-dev-helm/commit/e6cdddb386d7244ebb0d55fccd210be0745f0db6))
* consolidate cross-references and resolve carried-over debts ([7c663dd](https://github.com/Crearize/ai-dev-helm/commit/7c663dd89114b010fcc9a6cb7d947a7ea24409a8))
* cover not-applicable paths and fix schema example details ([49de10c](https://github.com/Crearize/ai-dev-helm/commit/49de10cfd3954bbf17521a13db398ebce674782d))
* finalize report schema keys and update README flow ([ccfd52a](https://github.com/Crearize/ai-dev-helm/commit/ccfd52a0dbb53ddd6dfd931a0282a8561c96919a))
* fix catalog transition rules, paths and precedence ([912703a](https://github.com/Crearize/ai-dev-helm/commit/912703a506c75723121a48f254c15f3e4767306c))
* fix gate control-plane paths and add hook-registration files to carve-out ([f7dd909](https://github.com/Crearize/ai-dev-helm/commit/f7dd9099c35c740888078caab0a5e049b590d425))
* fix rule annotations for distribution paths and coverage accuracy ([f2b6fae](https://github.com/Crearize/ai-dev-helm/commit/f2b6fae2707338ad8bbe138797620ca9b4a54d15))
* fix schema JSON fragment and gate_override binding notes ([aaeb269](https://github.com/Crearize/ai-dev-helm/commit/aaeb269457d7d4d02dfff322c81592124c06da55))
* fix stack rule references, coverage claims and marker conventions ([bf56f0c](https://github.com/Crearize/ai-dev-helm/commit/bf56f0c97d61afaf05202ed0c568d1c2598832bd))
* flip phase-2 wiring notes from future to completed tense ([87d8f30](https://github.com/Crearize/ai-dev-helm/commit/87d8f3046535d3a7c352a4ef742695741b26542a))
* forbid duplicate override keys within a file (quality-policy §2) ([7cff55e](https://github.com/Crearize/ai-dev-helm/commit/7cff55edabe0700d105b758d06f266aaf3413bd7))
* make gate precedence one-directional and close Step 3.5 gap ([57020d2](https://github.com/Crearize/ai-dev-helm/commit/57020d2eaf50ac9b059f1043ce53e6459c355262))
* make phase-3 lint discoverable and fix coverage/lifecycle gaps ([b9a5efc](https://github.com/Crearize/ai-dev-helm/commit/b9a5efc271e3b907f35b550c0a339395e2415cdb))
* mark mutation pre-built configs as shipped (phase 4) ([ef0327f](https://github.com/Crearize/ai-dev-helm/commit/ef0327f428bf9aa5b27566e6f8118c526fd6df30))
* normalize override-key matching rule and add risk-downgrade audit trail ([8ea83b5](https://github.com/Crearize/ai-dev-helm/commit/8ea83b575d83b8a45ebcdc93f381848959892e23))
* Phase 1 quality harness foundation (quality policy, check catalog, rules restructuring) ([85b9d49](https://github.com/Crearize/ai-dev-helm/commit/85b9d4903001561066f4236e34220df9f33eb49c))
* polish catalog annotation consistency ([721c9fc](https://github.com/Crearize/ai-dev-helm/commit/721c9fcb98fd436b8eb82f52b0992a1a96211c7c))
* reconcile quality policy precedence and gate rules ([e757836](https://github.com/Crearize/ai-dev-helm/commit/e7578368dc8473f12e1d4827f0428d91840c7847))
* reference quality policy and check catalog from README ([3f5fcce](https://github.com/Crearize/ai-dev-helm/commit/3f5fcce3f006cbd99166f89861a13952f602ddff))
* resolve final review seams before merge ([03ecf3c](https://github.com/Crearize/ai-dev-helm/commit/03ecf3c3f841f9af27138a1f3026fc3729dcd70b))
* restructure generic coding rules with catalog references ([a0b23c9](https://github.com/Crearize/ai-dev-helm/commit/a0b23c942025eba7aad2009ba8fb63f0573b66f4))
* scope loop protection out of the final quality gate ([614fb1b](https://github.com/Crearize/ai-dev-helm/commit/614fb1b20d7f042e183607ae583c5a68a951cf3a))
* **skills:** wire pre-built mutation configs in lint-scaffolding ([f9aa111](https://github.com/Crearize/ai-dev-helm/commit/f9aa111e2ac52d454bb18f7075078e0a036e151e))
* split stack rules into generic vs stack-specific with catalog refs ([5a67991](https://github.com/Crearize/ai-dev-helm/commit/5a67991eaed1593fdf8997ff83a80f64d22771f5))
* sync E2E application example with revised matrix ([674c262](https://github.com/Crearize/ai-dev-helm/commit/674c2629ef8da6b0b36ed8c51b58355c7c297242))

## [1.9.1](https://github.com/Crearize/ai-dev-helm/compare/v1.9.0...v1.9.1) (2026-08-12)


### Fixed

* close quality-gate bypass and mis-resolution paths in PreToolUse hook ([a586f8f](https://github.com/Crearize/ai-dev-helm/commit/a586f8fc771e79af984ac1c4ee1ec7896d906260))
* close quality-gate bypass and mis-resolution paths in PreToolUse hook ([0b7271b](https://github.com/Crearize/ai-dev-helm/commit/0b7271b1246c7ca60c43215f3820d2b5dc7f278b))

## [1.9.0](https://github.com/Crearize/ai-dev-helm/compare/v1.8.3...v1.9.0) (2026-08-12)


### Added

* lighten quality-check cycles and bind flag to commit ([#70](https://github.com/Crearize/ai-dev-helm/issues/70)) ([03bf027](https://github.com/Crearize/ai-dev-helm/commit/03bf027fa460579b9c27abc2d9b27f22dd954d00))
* migrate quality gate from push to merge with commit-bound flag ([#70](https://github.com/Crearize/ai-dev-helm/issues/70)) ([aac209e](https://github.com/Crearize/ai-dev-helm/commit/aac209e226c4ac7ac0a706b4bc080a6c7b09bd47))
* migrate quality gate to merge-time with commit-bound flag ([635f465](https://github.com/Crearize/ai-dev-helm/commit/635f4650a32eedf16a88c22422db6992a2c5948a))


### Documentation

* align self-improvement and implementation-report with merge gate ([#70](https://github.com/Crearize/ai-dev-helm/issues/70)) ([40ed249](https://github.com/Crearize/ai-dev-helm/commit/40ed249f07f8c619e6782fd75d914aa6fdf7e71b))
* sweep remaining push-gate wording in README ([#70](https://github.com/Crearize/ai-dev-helm/issues/70)) ([d1f80e6](https://github.com/Crearize/ai-dev-helm/commit/d1f80e674744d7538cfac13f4646357fb5d69baf))
* sync harness templates with merge-gate workflow ([#70](https://github.com/Crearize/ai-dev-helm/issues/70)) ([e728dda](https://github.com/Crearize/ai-dev-helm/commit/e728dda936fbddd718d8794c29b72117fa64acf7))
* update gate documentation for merge-based workflow ([#70](https://github.com/Crearize/ai-dev-helm/issues/70)) ([2696148](https://github.com/Crearize/ai-dev-helm/commit/2696148198b0825f9428b240ceb91d57d06772d0))

## [1.8.3](https://github.com/Crearize/ai-dev-helm/compare/v1.8.2...v1.8.3) (2026-08-04)


### Fixed

* make quality-gate hook cross-platform via Node script ([42cc473](https://github.com/Crearize/ai-dev-helm/commit/42cc473067e0790c1e2fec15f54f3bb7250e5b2c))
* resolve template/sync inconsistencies from subagent-driven default ([5958950](https://github.com/Crearize/ai-dev-helm/commit/59589505dc398bde7c8867bc86831ef131ae2822))
* resolve template/sync inconsistencies from subagent-driven default (closes [#63](https://github.com/Crearize/ai-dev-helm/issues/63)) ([1a77e48](https://github.com/Crearize/ai-dev-helm/commit/1a77e480f911bdb286888a5642d0a335f94434aa))

## [1.8.2](https://github.com/Crearize/ai-dev-helm/compare/v1.8.1...v1.8.2) (2026-08-04)


### Fixed

* restrict Haiku instead of Sonnet in subagent model selection ([cea6a1e](https://github.com/Crearize/ai-dev-helm/commit/cea6a1e724727b0e78422f7a6eb4101f1c5db50b))
* restrict Haiku instead of Sonnet in subagent model selection ([ab57834](https://github.com/Crearize/ai-dev-helm/commit/ab578345b60168b556b24cfd17dab8982a8a1e43))

## [1.8.1](https://github.com/Crearize/ai-dev-helm/compare/v1.8.0...v1.8.1) (2026-08-04)


### Fixed

* **superpowers:** sync skills v6.1.1 → v6.2.0 ([01c19ed](https://github.com/Crearize/ai-dev-helm/commit/01c19ed11fb4455fc0832c30f238fa2c50203861))

## [1.8.0](https://github.com/Crearize/ai-dev-helm/compare/v1.7.2...v1.8.0) (2026-08-04)


### Added

* default to subagent-driven execution and update phase-based model selection (closes [#59](https://github.com/Crearize/ai-dev-helm/issues/59)) ([30b6c60](https://github.com/Crearize/ai-dev-helm/commit/30b6c60262c815ca064a346441f5f18783128181))
* サブエージェント駆動実行のデフォルト化とフェーズ別モデル選定の更新 ([0ebca11](https://github.com/Crearize/ai-dev-helm/commit/0ebca118f93a5c673db903c5b39529c9b2b8c4a5))

## [1.7.2](https://github.com/Crearize/ai-dev-helm/compare/v1.7.1...v1.7.2) (2026-07-23)


### Fixed

* make fix-nested-fences.sh executable and clean stale skill files on sync ([1d2a9e4](https://github.com/Crearize/ai-dev-helm/commit/1d2a9e43cc20bf749cc68c181778ed110ca513d5))
* make fix-nested-fences.sh executable and clean stale skill files on sync ([3e09444](https://github.com/Crearize/ai-dev-helm/commit/3e09444c12febd015a55173e10a947e3778a48ad))
* **superpowers:** sync skills to v6.1.1 ([6e53f6e](https://github.com/Crearize/ai-dev-helm/commit/6e53f6e8341044c1d7ce45efc15027afe4e69029))
* **superpowers:** sync skills v5.1.0 → v6.1.1 ([45bd23f](https://github.com/Crearize/ai-dev-helm/commit/45bd23fbfc44683157dc6af218f5ceaae650a68e))

## [1.7.1](https://github.com/Crearize/ai-dev-helm/compare/v1.7.0...v1.7.1) (2026-07-01)


### Documentation

* update model selection for Sonnet 5 and Fable 5 (closes [#51](https://github.com/Crearize/ai-dev-helm/issues/51)) ([9896f24](https://github.com/Crearize/ai-dev-helm/commit/9896f249fcfcad626e1aa9106063b294822e7d17))

## [1.7.0](https://github.com/Crearize/ai-dev-helm/compare/v1.6.0...v1.7.0) (2026-06-10)


### Added

* add subagent model selection guidance ([#37](https://github.com/Crearize/ai-dev-helm/issues/37)) ([e85583b](https://github.com/Crearize/ai-dev-helm/commit/e85583ba56a5334fc8b3041912b5bf6d3d404a37))
* optimize worktree dependency setup with lazy install and shared caches (closes [#39](https://github.com/Crearize/ai-dev-helm/issues/39)) ([#46](https://github.com/Crearize/ai-dev-helm/issues/46)) ([0b95f3a](https://github.com/Crearize/ai-dev-helm/commit/0b95f3a465287bbb4fcb94672884be48f2c230dc))
* record applied ai-dev-helm version in .ai-dev-helm.json (closes [#42](https://github.com/Crearize/ai-dev-helm/issues/42)) ([#47](https://github.com/Crearize/ai-dev-helm/issues/47)) ([369ff6d](https://github.com/Crearize/ai-dev-helm/commit/369ff6dacc04388637690d3bcfa95fc94b3ba14f))
* reduce review cost for docs/infra-only changes and add persona review guides (closes [#38](https://github.com/Crearize/ai-dev-helm/issues/38), closes [#40](https://github.com/Crearize/ai-dev-helm/issues/40)) ([#45](https://github.com/Crearize/ai-dev-helm/issues/45)) ([75d6a8c](https://github.com/Crearize/ai-dev-helm/commit/75d6a8cf226adfd377e282e3b5fb9566c66123cb))


### Fixed

* harden push gate detection and add PowerShell command rules (closes [#43](https://github.com/Crearize/ai-dev-helm/issues/43)) ([#48](https://github.com/Crearize/ai-dev-helm/issues/48)) ([5dada2a](https://github.com/Crearize/ai-dev-helm/commit/5dada2adacbbef349db93bdede545b1c687e03b1))
* recover npm publish from tlog conflicts ([#34](https://github.com/Crearize/ai-dev-helm/issues/34)) ([10bdbdd](https://github.com/Crearize/ai-dev-helm/commit/10bdbddb6e318ca20afd12e710a13c8055aab327)), closes [#33](https://github.com/Crearize/ai-dev-helm/issues/33)
* widen outer code fences nested inside prompt templates (closes [#41](https://github.com/Crearize/ai-dev-helm/issues/41)) ([#44](https://github.com/Crearize/ai-dev-helm/issues/44)) ([7c30de6](https://github.com/Crearize/ai-dev-helm/commit/7c30de618681d8d1bcadeb53b0094899d44a1b28))

## [1.6.0](https://github.com/Crearize/ai-dev-helm/compare/v1.5.0...v1.6.0) (2026-06-09)


### Added

* expand harness workflows for v1.6 ([#31](https://github.com/Crearize/ai-dev-helm/issues/31)) ([5668b70](https://github.com/Crearize/ai-dev-helm/commit/5668b70451e938bf84139d780613e4c40339c2f1))

## [1.5.0](https://github.com/Crearize/ai-dev-helm/compare/v1.4.0...v1.5.0) (2026-05-28)


### Added

* グローバル設定テンプレートのモデルを claude-opus-4-8 に更新 ([#28](https://github.com/Crearize/ai-dev-helm/issues/28)) ([a25c06b](https://github.com/Crearize/ai-dev-helm/commit/a25c06baa07304f92ab80c2909c8a561df46acad)), closes [#27](https://github.com/Crearize/ai-dev-helm/issues/27)

## [1.4.0](https://github.com/Crearize/ai-dev-helm/compare/v1.3.5...v1.4.0) (2026-05-20)


### Added

* Codex CLI 対応をハーネスに追加 ([#25](https://github.com/Crearize/ai-dev-helm/issues/25)) ([d803253](https://github.com/Crearize/ai-dev-helm/commit/d803253936ca74295e75781cffdbe3e726d30df2)), closes [#24](https://github.com/Crearize/ai-dev-helm/issues/24)

## [1.3.5](https://github.com/Crearize/ai-dev-helm/compare/v1.3.4...v1.3.5) (2026-05-17)


### Changed

* **ci:** rename release-please.yml to publish.yml ([#22](https://github.com/Crearize/ai-dev-helm/issues/22)) ([d42a8c5](https://github.com/Crearize/ai-dev-helm/commit/d42a8c5084cc0057487ac23cf08bf0d3b0ca9b0c))

## [1.3.4](https://github.com/Crearize/ai-dev-helm/compare/v1.3.3...v1.3.4) (2026-05-17)


### Fixed

* **ci:** inline publish step into release-please workflow ([#19](https://github.com/Crearize/ai-dev-helm/issues/19)) ([3737b13](https://github.com/Crearize/ai-dev-helm/commit/3737b132baaafd3b905c8c1fb394c42c3f9ef125))
* **ci:** unify publish into release-please.yml (single trusted publisher) ([#21](https://github.com/Crearize/ai-dev-helm/issues/21)) ([2838a71](https://github.com/Crearize/ai-dev-helm/commit/2838a713146b7c14daf710a3bb5a55c92f284f8b))

## [1.3.3](https://github.com/Crearize/ai-dev-helm/compare/v1.3.2...v1.3.3) (2026-05-17)


### Fixed

* **ci:** chain publish from release-please via workflow_call ([#17](https://github.com/Crearize/ai-dev-helm/issues/17)) ([739e8df](https://github.com/Crearize/ai-dev-helm/commit/739e8df4cae99481cbcc234995efbaea6cad4d74))

## [1.3.2](https://github.com/Crearize/ai-dev-helm/compare/v1.3.1...v1.3.2) (2026-05-17)


### Fixed

* **ci:** use Node 24 + latest npm for Trusted Publishing ([#14](https://github.com/Crearize/ai-dev-helm/issues/14)) ([938c463](https://github.com/Crearize/ai-dev-helm/commit/938c463af6aa1bb07c8df04a2245ff717d1f1a0d))


### CI

* introduce release-please for automated version & release PRs ([#15](https://github.com/Crearize/ai-dev-helm/issues/15)) ([8687de3](https://github.com/Crearize/ai-dev-helm/commit/8687de32b9ac66d3cd4dd0ab898b3153876990f8))

## [Unreleased]

## [1.3.1] - 2026-05-17

### Added

- **`.github/workflows/publish.yml`**: GitHub Release が `published` になった時に npm へ自動公開するワークフローを追加 (#12)
  - トリガー: `release: published`（主） / `workflow_dispatch`（手動リカバリ用）
  - リリースタグと `package.json.version` の整合性を `npm publish` 前に検証
  - publish 前に `npm ci` と `npm test` を実行して品質ゲートを担保
  - 認証は **Trusted Publishing (OIDC)** を使用（`id-token: write` 権限のみで `NPM_TOKEN` 不要）
  - `npm publish --provenance` で発行元の証明（provenance attestation）を付与

## [1.3.0] - 2026-05-17

### Changed

- superpowers スキルを v5.0.6 → v5.1.0 に同期 (#1)
  - `finishing-a-development-branch`: ワークスペース状態を判別する Step 2「Detect Environment」を追加。通常リポジトリ／named-branch worktree／detached HEAD の3パターンに応じてメニューと cleanup 処理を切り替え
  - `using-git-worktrees`: 「REQUIRED で worktree を作成」から「分離されたワークスペースを保証する（既存の worktree があれば検証する）」運用に緩和
  - `executing-plans`: `using-git-worktrees` への依存表現を緩和方針に追従
  - `requesting-code-review` / `code-reviewer.md`: レビュアー手順とプロンプト構成を刷新
  - `subagent-driven-development` / `code-quality-reviewer-prompt.md`: サブエージェント運用のガイダンスを更新
  - `systematic-debugging/root-cause-tracing.md`: 表現修正
  - `using-superpowers` / `writing-plans`: 軽微な修正

### Added

- `skills/superpowers/writing-skills/persuasion-principles.md`: スキル設計時に活用する「説得の原則」リファレンスを新規追加

## [1.2.0] - 2026-04-19

### Added

- `feature-documentation` スキル: 機能・サービス・要件・プロジェクト前提条件などを「永続ドキュメント」として蓄積する運用を必須化
  - 新規ならドキュメント作成、既存があれば更新（全面書き換え禁止）
  - 保存場所は既存ディレクトリを自動検索、なければユーザーに候補提示して確認
  - 詳細テンプレート（概要 / 目的 / スコープ / アーキテクチャ / API / データモデル / 設計判断 / 運用上の注意）。変更履歴セクションは git で追跡可能なため除外
- `quality-check` に Step 0「ドキュメント更新の確認」ゲートを追加
  - 機能変更（新規ファイル / API 変更 / 振る舞いの変更）があるのにドキュメント更新差分が `git diff` に存在しない場合はエラーで停止し、`feature-documentation` を促す
- `.quality-check-report.json` スキーマに `documentation` フィールドを追加（`status: "updated" | "not_required"`、対象ファイル一覧）

### Changed

- `shared/documents/quick-checklist.md` の「During Implementation」「Documentation Update Checks」に `feature-documentation` への参照を追加
- `README.md` のスキル一覧表に `feature-documentation` を追加

## [1.1.0] - 2026-04-09

### Added

- `personal` コマンドに Claude モデルバージョン自動検出＆アップグレード機能
  - 既存設定の `model` がテンプレートと異なる場合、対話プロンプトで確認
  - `--upgrade-model` フラグで非対話アップグレード対応
- `mergeSettings` に `upgradeKeys` オプション（指定キーをテンプレート値で強制上書き）

### Changed

- グローバル設定テンプレートのモデルを `claude-opus-4-6` → `claude-opus-4-7` に更新

## [1.0.0] - 2026-04-09

### Added

- Node.js CLI with `init` and `personal` subcommands
- Interactive setup for Claude Code and Cursor
- superpowers skills (14 development process skills)
- Project skills (8 project operation skills)
- Tech stack support: java-springboot, nextjs-react
- Shared development documents and review guides
- PR template generation
- Global safety settings for personal environments
- `--help`, `--version`, `--dry-run`, `--verbose` CLI options
- Vitest test suite (unit and integration tests)
- OSS standard files (LICENSE, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT)
- Automated superpowers sync via GitHub Actions with auto-merge

### Security

- Input validation for project names (reject control characters)
- Safe template replacement (escape regex special characters)
- EOF handling to prevent infinite loops in prompts
- Error handling with cleanup for partial file operations
