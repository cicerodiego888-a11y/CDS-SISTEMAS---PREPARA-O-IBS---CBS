# DESTAXA-PIX-14 — Correção da exibição do QR Code no computador

**Data:** 2026-12-08  
**Status:** implementação concluída — **aguardar auditoria do Tech Lead**  
**Base:** diagnóstico DESTAXA-PIX-13  
**Proibições respeitadas:** sem cobrança PIX, DLL financeira, permit, sessão, venda, gate, allowlist, estorno, migration, alteração de cancelamento, commit/push

---

## 1. Arquivos modificados

| Arquivo | Mudança |
| --- | --- |
| `backend/services/tef/destaxa/destaxaProtocolo.js` | Envelope `QRCODE;payload;tipo=…`; classificação TXT/EMV/PNG/inválido |
| `frontend/pdv/js/pdvTefContinuidade.js` | Preferência com diag + `response.ok`; normalizarAcao sem marcador `QRCODE` |
| `frontend/pdv/js/pdv.js` | Injeta `pixQrLocalExibicao` no contexto de continuidade |
| `tests/tef/destaxa-pix14-qr-exibicao-computador.test.js` | **novo** — fixtures sintéticas |
| `tests/tef/destaxa-pix10-local-exibicao-qr-diagnostico.test.js` | Gap QRCODE fechado |
| `docs/homologacao/tef/DESTAXA-PIX-14/RELATORIO.md` | Este relatório |
| `docs/homologacao/tef/DESTAXA-PIX-14/EVIDENCIA-PREFERENCIA-E-PARSER.json` | Evidência sintética/RO |

**Não alterados:** cancelamento PDV, gates, allowlist, schema, `/tef/pagar`.

---

## 2. Evidência de leitura da preferência

- JSON oficial (PIX-13 RO): `pixQrLocalExibicao=TELA_DO_COMPUTADOR`.
- `pdv.js`: antes de `conduzirContinuidade`, `GET /tef/configuracao` e passa `pixQrLocalExibicao` no contexto.
- `obterLocalExibicaoQrPix`:
  - usa contexto se presente;
  - exige `response.ok` + JSON objeto;
  - falha → `console.warn('[DESTAXA-PIX-14]…')` + `_pixQrLocalExibicaoDiag` + fallback **PINPAD** (compatibilidade, não silencioso).

---

## 3. Testes do parser (fixtures sintéticas)

Fixtures em `destaxa-pix14-qr-exibicao-computador.test.js` (**não** são evidência de TX real):

| Fixture | Resultado |
| --- | --- |
| QRCODE + TXT/EMV | payload `000201…`; `exibirQrTela=true` |
| QRCODE + PNG base64 | `tipoQr=PNG` |
| QRCODE + PNG hex `89504E` | mesma sequência → base64 |
| Campos com `;` (timeout/chave) | preservados |
| Incompleto / inválido / truncado | `exibirQrTela=false` |
| EMV direto (sem envelope) | regressão OK |

---

## 4. Evidência de `exibirQrPix`

Teste sintético: `TELA_DO_COMPUTADOR` → 1 chamada `exibirQrPix` (payload + valor + vendaId) + `displayAck`.  
`PINPAD` → 0 chamadas modal + `displayAck`.  
Sem `/tef/pagar` no branch QR.

---

## 5. Regressões

```text
node --test destaxa-pix10 / pix11 / pix12 / pix14
→ 37/37 PASS
```

PIX-13: diagnóstico documental (sem suite automatizada); gaps de preferência/parser endereçados aqui. Cancelamento (Diag. 1 do PIX-13) **fora** desta sprint.

---

## 6. Fluxo financeiro

Inalterado:

- Continuidade via `/tef/continuar` + `displayAck`.
- Sem segunda `/tef/pagar`.
- Payload DLL não reconstruído por inferência (só segmentação do envelope / encoding hex→base64 da mesma sequência PNG).
- UNKNOWN não fecha modal (comportamento PIX-11 preservado).
- Cancelamento PDV não modificado.

---

## Próximo passo

**Aguardar auditoria do Tech Lead** antes de homologação real no PinPad + tela.
