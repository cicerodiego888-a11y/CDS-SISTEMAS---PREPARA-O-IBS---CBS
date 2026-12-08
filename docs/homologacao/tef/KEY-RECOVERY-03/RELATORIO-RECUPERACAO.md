# KEY-RECOVERY-03 — Tentativa de recuperação (autorizada pelo PO)

**Data:** 2026-12-07  
**Autorização:** PO — “está autorizado, pode recuperar, fazer o possível”  
**Fingerprint alvo:** `1c6d56245ac4e501`  
**Resultado:** **BLOQUEADO — material insuficiente**  
**Rewrap:** **não executado** (sem origem legítima recuperável)  
**Chave nova:** **não gerada**  
**Stores / Local State / banco:** **não substituídos**  
**Host / permits / ops financeiras:** **não iniciados**

---

## 1. O que foi tentado

| # | Via | Resultado |
| --- | --- | --- |
| 1 | Decrypt store BC `875ecf8a…` no perfil `User` / `cds-sistemas-erp` | **FALHOU** (`TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU`) |
| 2 | Decrypt store oficial `ceb5fe40…` no mesmo perfil | **FALHOU** (mesmo erro) |
| 3 | Decrypt com Local State sealed MRT `26052081…` | **FALHOU** — OSCrypt `NTE_BAD_KEY_STATE (0x8009000B)` |
| 4 | Vínculo `mbc-secret-store.key` (BC e oficial) × fingerprint | **não batem** (`090f0fcc…` / `d645a493…`) |
| 5 | Varredura de arquivos 64-hex em ProgramData + docs TEF | **0** com fingerprint `1c6d56245ac4e501` |
| 6 | Conta/sessão Windows `cicer` | **ausente** no SAM (KEY-RECOVERY-02) |
| 7 | `secret.hex` residual de TESTES-10 | **ausente** |
| 8 | Espelho Desktop cicer (`E:\Users\cicer\Desktop\MercantilFiscal\dados\.tef-signing-key.v1`) | **mesmo** SHA `875ecf8a…` — ciphertext duplicado, **sem** DPAPI |
| 9 | `mercadao-BC STORE.bak` no Desktop cicer | SQLite (46 MB), **não** é store TEF |

Evidências: `EVIDENCIA-PROBE-ATUAL.json`, `EVIDENCIA-PROBE-SEALED.json`, `EVIDENCIA-VINCULO-MBC.json`, `EVIDENCIA-BUSCA-HEX.json`.

---

## 2. Por que a autorização sozinha não basta

O ciphertext histórico **existe** (`dados-bc stire novo\.tef-signing-key.v1`).  
O que falta é o **segredo em claro** ou uma **sessão DPAPI/OSCrypt** capaz de abri-lo.

Nesta estação:

- usuário atual = `User` (FIRST_INSTALL, Local State `09150527…`);
- conta `cicer` = removida do Windows;
- Local State MRT sealed = arquivo íntegro, mas chave OSCrypt inacessível sem DPAPI de `cicer`.

Sem um desses elementos, **não há caminho técnico seguro** para rewrap. Gerar chave nova quebraria a linha de reconciliação/fingerprint histórico — **não feito**.

---

## 3. O que o PO ainda precisa entregar

Para desbloquear de fato (próxima execução já autorizável):

1. **Arquivo/custódia** da `TEF_ENCRYPTION_KEY` (64 hex) com fingerprint `1c6d56245ac4e501`, **ou**  
2. **Login Windows** do titular histórico com DPAPI intacto capaz de abrir o store `875ecf8a…`.

Com isso, o harness `probe-decrypt-rewrap.js` (modo `rewrap`) já está pronto para:

- validar fingerprint;
- backup dos stores;
- regravar `.tef-signing-key.v1` no `safeStorage` do `User`.

---

## 4. Estado operacional

| Item | Estado |
| --- | --- |
| Diálogo `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU` no `npm start` | **Esperado** até rewrap |
| Shutdown limpo (TEF-STARTUP-SHUTDOWN-01) | **OK** (sem `napi_throw` no boot pós-fix) |
| ERP utilizável / Host VALIDATED | **Não** |

**Fim KEY-RECOVERY-03 — autorizado, executado o possível, recuperado nada sem origem criptográfica.**
