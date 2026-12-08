# DESTAXA-ENV-RESTORE-02 — Ativação do ambiente de homologação

**Data:** 2026-12-07  
**Autorização:** PO — Opção A (sessão `DB_DIR` somente)  
**Diretório candidato:** `C:\ProgramData\MercantilFiscal\dados-bc stire novo`  
**Estado final:** **ATIVAÇÃO PARCIAL — ERP não permanece ativo**  
**Motivo do bloqueio:** `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU` (store histórico órfão no perfil `User`)  
**Operações financeiras:** **Nenhuma**  
**Native Host / permits / leases / rewrap:** **Não executados**

---

## 1. Pré-ativação

| Check | Resultado |
| --- | --- |
| ERP / PDV / Electron | Encerrados |
| `VSPagueClient.exe` | UP (não utiliza `mercadao.db` CDS) |
| `DB_DIR` User / Machine | **Vazios** (sem permanente) |
| Par BC DB + store | `decd9410…` + `875ecf8a…` |
| Par oficial `dados` | `40d99145…` + `ceb5fe40…` (distinto) |

Baseline de hashes: `DESTAXA-ENV-RESTORE-01/EVIDENCIA-PRECHECK-RO.json`.

---

## 2. Ativação (sessão)

Comando efetivo (herança de ambiente da sessão PowerShell):

```text
DB_DIR=C:\ProgramData\MercantilFiscal\dados-bc stire novo
electron.cmd electron-erp.js --cds-forcar-local
```

- PID Electron: **3176** (`startupId` `cf355e98-892d-4755-8196-ff4dd9729159`)
- Logs: `erp-startup.log` / `erp-startup.err.log`

### 2.1 Caminho efetivo (diagnóstico)

Stdout do ERP:

```text
======================================
BANCO OFICIAL EM USO:
C:\ProgramData\MercantilFiscal\dados-bc stire novo\mercadao.db
======================================
```

Eventos: `DATABASE_OPENING` → `DATABASE_CONNECTION_OPENED` (~327 ms).  
**Aceite de path:** **OK** — `DB_DIR` de sessão apontou para o candidato.

### 2.2 Bloqueio criptográfico (hard stop)

Stderr:

```text
[TEF] Startup bloqueado por falha criptográfica: {
  modulo: 'erp',
  etapa: 'provisionamento-da-chave',
  codigo: 'TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU',
  ...
}
```

Contexto do perfil: `modo: FIRST_INSTALL`, `roteamento: FIRST_INSTALL_EXISTENTE`, store presente → hard-fail (comportamento DESTAXA-17H-01).  
Em seguida: `ELECTRON_SHUTDOWN_REQUESTED` e encerramento (FATAL `napi_throw` no shutdown do SQLite — sem escrita de schema/migration registrada).

**ERP não permaneceu em execução.** Nenhuma cobrança, débito, crédito, PIX, estorno, permit ou lease.

---

## 3. Hashes antes × depois

| Arquivo (BC) | SHA-256 | Antes = Depois |
| --- | --- | --- |
| `mercadao.db` | `decd94101e6e1bb0af39a6e037f8cfc0a38623bfe234f3d4d1439d1b6082ddcb` | **Sim** |
| `mercadao.db-wal` | `4aa94f6d064d966ff4065415d8d108ec831e584601b418e915809b19ec9843fd` | **Sim** |
| `mercadao.db-shm` | `0bcd7409120abc678285236ec34fee7039158230a7945b390de973031be05abd` | **Sim** (mtime atualizado na abertura) |
| `.tef-signing-key.v1` | `875ecf8addf7a0addcca778a7fadc157a275d8f81c66b68805a2dced95459167` | **Sim** |

| Arquivo (`dados` oficial) | SHA-256 | Intactos |
| --- | --- | --- |
| `mercadao.db` | `40d99145ea7dd6e9397cf8bb8c9a781e94bda0c3481dbcde10e87f9b87e292dd` | **Sim** |
| `mercadao.db-wal` | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` (0 B) | **Sim** |
| `mercadao.db-shm` | `fd4c9fda9cd3f9ae7c962b0ddf37232294d55580e1aa165aa06129b8549389eb` | **Sim** |
| `.tef-signing-key.v1` | `ceb5fe40fb4ae1647d1c6f5b24c1bf8958a68401fef1d5a8ad9fe0618588c8d6` | **Sim** |

**WAL:** hash e tamanho (4 124 152 B) preservados — **sem checkpoint**.  
**SHM BC:** conteúdo idêntico; mtime avançou em `~19:17Z` (abertura ERP + consulta RO).  
**Mistura de diretórios:** nenhuma.

---

## 4. Validação somente leitura (pós-ativação)

Evidência: `EVIDENCIA-POS-ATIVACAO-RO.json` (script `pos-ativacao-ro.js`, `DatabaseSync` **readOnly**).

| Critério | Resultado |
| --- | --- |
| `PRAGMA integrity_check` | **ok** |
| Transações TEF | **20** (ids 1–20) |
| TEF19 | preservada (`erro` / `pix_tef` / `venda_id=105`) |
| TEF20 | preservada (`nao_realizada` / `pix_tef`) |
| PinPad id=1 | **COM5** (`habilitado=1`, `ativo=1`) |
| Store no mesmo `DB_DIR` | **Sim** (`875ecf8a…`) |
| `dados` original | **Inalterado** |

Distribuição de status TEF (RO): aprovado 9 · erro 1 · nao_realizada 4 · negado 6.

---

## 5. Critérios de aceite

| Critério | Status |
| --- | --- |
| `DB_DIR` efetivo = candidato | **OK** (log ERP) |
| Banco de homologação reconhecido | **OK** |
| 20 transações | **OK** |
| COM5 | **OK** |
| Store histórico no mesmo diretório | **OK** |
| WAL / SHM preservados (hash) | **OK** |
| `dados` inalterado | **OK** |
| Nenhuma operação financeira | **OK** |
| ERP permanece ativo para uso | **FALHA** — `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU` |

---

## 6. Reversão

| Ação | Resultado |
| --- | --- |
| ERP encerrado | **Sim** (bloqueio TEF + exit) |
| Remover `DB_DIR` da sessão | **Feito** (`$env:DB_DIR` limpo) |
| `DB_DIR` User / Machine | Continuam **vazios** → default = `...\MercantilFiscal\dados` |
| Apagar/mover arquivos | **Não** |
| Reinício permanente | **Não necessário** |

Próximo start **sem** `DB_DIR` de sessão volta ao diretório oficial `dados`.

---

## 7. Gates respeitados

| Gate | Cumprido |
| --- | --- |
| Não iniciar Native Host | Sim |
| Não descriptografar / rewrap | Sim |
| Não emitir permits / leases | Sim |
| Não cobrança / débito / crédito / PIX / estorno | Sim |
| Não migrations / seeds / schema | Sim |
| Não checkpoint / limpeza WAL | Sim |
| Não `DB_DIR` permanente | Sim |
| Não misturar arquivos dos dois dirs | Sim |

---

## 8. Conclusão e próximo bloqueio para o PO

A Opção A **prova o roteamento**: com `DB_DIR` só na sessão, o ERP oficial abre o banco candidato (`dados-bc stire novo`) e o par store/DB de homologação permanece íntegro. O ambiente **não fica utilizável** porque o provisionamento TEF hard-fail na descriptografia do store `875ecf8a…` neste perfil Windows (`User`).

**Bloqueio remanescente (fora deste sprint):** recuperação legítima da chave / custódia (KEY-RECOVERY) **antes** de Host, permits ou qualquer operação financeira.

**Parada após validação — conforme autorizado.**
