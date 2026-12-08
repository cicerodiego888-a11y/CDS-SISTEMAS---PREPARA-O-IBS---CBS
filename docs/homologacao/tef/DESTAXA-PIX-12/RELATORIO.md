# DESTAXA-PIX-12 — Ajuste semântico da exibição do QR Code PIX

**Data:** 2026-12-08  
**Status:** implementação concluída — **aguardar auditoria do Tech Lead**  
**Base:** DESTAXA-PIX-11 (chave/valores internos preservados)  
**Proibições respeitadas:** sem cobrança PIX, DLL financeira, permit, sessão, venda, gate, allowlist, estorno, migration, banco oficial, commit/push

---

## Confirmação Destaxa (fonte da sprint)

1. `displayAck` faz o Client exibir o QR no PinPad.
2. PinPad conectado ⇒ QR no PinPad.
3. CDS **não** controla a exibição no PinPad.
4. CDS controla **somente** se o QR **também** aparece no computador.

**Registro expresso:** o CDS controla somente a exibição adicional no computador. A exibição no PinPad é controlada pelo Client Destaxa.

---

## 1. Arquivos modificados

| Arquivo | Mudança |
| --- | --- |
| `frontend/erp/js/configuracao_tef.js` | Rótulo, opções UI, descrições; aliases de normalização |
| `backend/services/tef/pixQrLocalExibicaoPreferencia.js` | Comentário semântico + aliases `PINPAD + COMPUTADOR` |
| `frontend/pdv/js/pdvTefContinuidade.js` | Comentário PIX-12 + mesma normalização |
| `backend/services/configuracaoService.js` | Comentário DEFAULT |
| `backend/services/tef/tefConfigService.js` | Comentário save |
| `tests/tef/destaxa-pix11-qr-local-exibicao.test.js` | Asserts alinhados à nova UI |
| `tests/tef/destaxa-pix12-qr-semantica-exibicao.test.js` | **novo** — Bloco E |
| `docs/homologacao/tef/DESTAXA-PIX-11/RELATORIO-QR-LOCAL-EXIBICAO.md` | Adendo PIX-12 |
| `docs/homologacao/tef/DESTAXA-PIX-12/RELATORIO.md` | Este relatório |
| `docs/homologacao/tef/DESTAXA-PIX-12/EVIDENCIA-UI-SEMANTICA.json` | Evidência de interface |

**Não alterados:** chave `pixQrLocalExibicao`, valores `PINPAD` / `TELA_DO_COMPUTADOR`, schema SQLite, fluxo `/tef/pagar` / ledger / gates.

---

## 2. Evidências da nova interface

Configuração TEF → aba Operações:

- **Rótulo:** “Exibição adicional do QR Code no computador”
- **Opção 1:** `PINPAD` — “Exibe o QR Code no PinPad. Não exibe adicionalmente no computador.”
- **Opção 2:** rótulo **PINPAD + COMPUTADOR**, `value="TELA_DO_COMPUTADOR"` — “Exibe o QR Code no PinPad e também na tela do computador.”
- **Nota:** “O CDS controla somente a exibição adicional no computador. A exibição no PinPad é controlada pelo Client Destaxa.”
- Sem texto de exclusividade.

Arquivo: `EVIDENCIA-UI-SEMANTICA.json`.

---

## 3. Evidência de persistência

- Chave técnica: `pixQrLocalExibicao` (inalterada).
- Valores internos: `PINPAD` \| `TELA_DO_COMPUTADOR` (inalterados).
- Preferência PIX-11 já salva continua válida.
- Ausente/inválido → `PINPAD`.
- Alias UI `PINPAD + COMPUTADOR` normaliza para `TELA_DO_COMPUTADOR`.
- Cobertura: testes PIX-11 (persistência) + PIX-12 itens 4–6.

---

## 4. Resultado dos testes

```bash
node --test tests/tef/destaxa-pix10-local-exibicao-qr-diagnostico.test.js \
  tests/tef/destaxa-pix11-qr-local-exibicao.test.js \
  tests/tef/destaxa-pix12-qr-semantica-exibicao.test.js
```

| Suite | Resultado |
| --- | --- |
| DESTAXA-PIX-10 | 7/7 PASS |
| DESTAXA-PIX-11 | 10/10 PASS |
| DESTAXA-PIX-12 | 10/10 PASS |
| **Total** | **27/27 PASS** |

Bloco E (PIX-12): PINPAD sem modal; PINPAD+COMPUTADOR com modal; `displayAck` nos dois; compatibilidade antiga; persistência; default; QR inválido; UNKNOWN; sem `/tef/pagar` duplicado; UI sem exclusividade.

---

## 5. Fluxo financeiro

Inalterado:

- `displayAck` em ambos os modos.
- Payload DLL não reconstruído.
- Continuidade via `/tef/continuar` (sem segundo `/tef/pagar`).
- Sem cobrança/DLL/permit/sessão nesta sprint.

---

## 6. Pendências remanescentes

- Homologação visual real no PinPad + PC **após** auditoria do Tech Lead.
- Comportamento do PinPad continua 100% sob Client Destaxa; CDS não oferece “só computador”.

---

## Critérios de aceite

| Critério | Status |
| --- | --- |
| Interface não promete exclusividade | OK |
| Semântica Destaxa refletida | OK |
| Preferências anteriores OK | OK |
| `displayAck` correto | OK |
| Fluxo financeiro inalterado | OK |
| Regressão PIX-10/11 | OK |
