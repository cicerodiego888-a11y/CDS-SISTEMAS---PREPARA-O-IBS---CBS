# TEF-STARTUP-SHUTDOWN-01 — Integridade do encerramento após falha criptográfica

**Data:** 2026-12-07  
**Tipo:** Auditoria + correção localizada do ciclo de vida Electron  
**Estado:** **CONCLUÍDO**  
**Banco oficial / WAL / SHM:** **não alterados**  
**Hard-fail TEF:** **preservado** (`TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU`)  
**Native Host / permits / decrypt / rewrap / ops financeiras:** **não executados**

---

## 1. Causa raiz do `napi_throw`

Evidência DESTAXA-ENV-RESTORE-02 (`erp-startup.log` / `.err.log`):

1. `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU` → `app.quit()`
2. `ELECTRON_SHUTDOWN_REQUESTED` (`before-quit`)
3. ~4 s depois: `BANCO OFICIAL EM USO` + `DATABASE_OPENING` → `PRAGMA_START`
4. `FATAL ERROR: Error::ThrowAsJavaScriptException napi_throw` (node_sqlite3 durante `FreeEnvironment`)

### Cadeia causal

No shutdown, `will-quit` / `window-all-closed` faziam:

```js
require('./backend/motores/equipamentos/connection/ConnectionManager')
```

`ConnectionManager` carrega `ConnectionRepository`, que tem **require top-level**:

```js
const db = require('../../../database'); // backend/database.js
```

Isso **abria o SQLite de forma assíncrona durante a destruição do isolate Node/Electron**. Callbacks nativos (`open` / `PRAGMA`) disparavam após o teardown → `napi_throw`.

O hard-fail TEF em si estava correto; o defeito era o **side-effect de limpeza no quit** puxando o stack de equipamentos/banco sob demanda.

`BACKEND_STARTING` pode não aparecer no log redirecionado (buffer `console.info` vs `console.log` de `BANCO OFICIAL`), mas os eventos `DATABASE_*` / `PRAGMA` confirmam carga de `backend/database.js`.

---

## 2. Correção

| Arquivo | Mudança |
| --- | --- |
| `backend/startupLifecycleGate.js` | **Novo** — `abortStartup` / `isStartupAborted` / env `CDS_STARTUP_ABORTED` |
| `electron-common.js` | Hard-fail TEF chama `abortStartup` antes do diálogo; aborta etapas posteriores; `before-quit` fecha SQLite **só se já estiver no `require.cache`**; ConnectionManager só via `encerrarConnectionManagerSeCarregado()` (nunca carrega no quit se ausente) |
| `backend/database.js` | Open callback e loop de PRAGMA respeitam abort: não seguem init; fecham handle (`DATABASE_OPEN_SKIPPED_STARTUP_ABORTED`) |

Hard-fail / soft-fail FIRST_INSTALL **inalterados** em regra de negócio (`avaliarSoftFailFirstInstallSemTef` + 17H-01).

---

## 3. Testes

Arquivos:

- `tests/electron/startup-tef-shutdown-01.test.js`
- `tests/electron/helpers/tef-shutdown-01-worker.js`

| Caso | Resultado |
| --- | --- |
| Gate aborta e expõe código | PASS |
| Open SQLite com abort **não** inicia PRAGMA | PASS |
| Open normal sem abort conecta + PRAGMA | PASS |
| Quit não exige ConnectionManager se fora do cache (estático) | PASS |
| Hard-fail TEF marca abort antes do quit (estático) | PASS |

Regressão executada (todos PASS):

- `tests/electron/startup-fix06c-lifecycle.test.js`
- `tests/electron/startup-database-init-fix06b.test.js`
- `tests/electron/startup-readiness.test.js`
- `tests/tef/destaxa-17h-01-fail-closed-chave-host.test.js`

**56** testes de regressão + **5** novos = verdes.  
Mocks/workers isolados com `DB_DIR` temporário — **sem** provocar falha criptográfica no ambiente oficial.

---

## 4. Critérios de aceite

| Critério | Status |
| --- | --- |
| Causa raiz do `napi_throw` identificada | **OK** — require ConnectionManager→Repository→database no quit |
| Correção localizada e testada | **OK** |
| Hard-fail criptográfico preservado | **OK** |
| Nenhuma operação no banco oficial | **OK** |
| Relatório entregue | **OK** |

---

## 5. Limitações

- Não remove o `require` top-level de `ConnectionRepository` (escopo maior); a correção impede esse carregamento **no caminho de quit prematuro**.
- `app.exit()` após drenagem do SQLite no `before-quit` quando o módulo já estava carregado; quit “limpo” sem DB carregado segue o fluxo Electron normal.
- Validação E2E com ERP oficial + store órfão **não** foi reexecutada neste sprint (proibido reabrir banco oficial / simular decrypt no ambiente de homologação). Recomenda-se smoke controlado pelo PO em janela futura.

---

## 6. Parada

Entrega encerrada após este relatório. Sem commit/push.
