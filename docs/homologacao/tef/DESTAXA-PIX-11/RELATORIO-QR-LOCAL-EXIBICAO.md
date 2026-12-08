# DESTAXA-PIX-11 — Preferência de exibição do QR Code PIX

**Data:** 2026-12-08  
**Status:** implementação concluída — **aguardar auditoria do Tech Lead** antes de homologação real  
**Proibições respeitadas:** sem cobrança PIX, sem DLL financeira, sem permit/sessão/venda/gate/allowlist/estorno/migration/banco oficial/commit/push

---

## 1. Arquivos modificados / criados

| Arquivo | Papel |
| --- | --- |
| `backend/services/tef/pixQrLocalExibicaoPreferencia.js` | **novo** — normalize / ler / gravar `pixQrLocalExibicao` no JSON avançadas |
| `backend/services/configuracaoService.js` | DEFAULT + `normalizeConfig` + `saveConfig` da chave |
| `backend/services/tef/tefConfigService.js` | `obterConfiguracao` / `salvarConfiguracao` mesclam a preferência (sem coluna TEF) |
| `frontend/erp/js/configuracao_tef.js` | Campo na aba **Operações** + load/save via cache TEF |
| `frontend/pdv/js/pdvTefContinuidade.js` | Branch PINPAD vs TELA + `displayAck` + leitura `/tef/configuracao` |
| `frontend/pdv/js/pdvTefProcessamentoModal.js` | `exibirQrPix` mostra valor + identificação da venda; QR não some em UNKNOWN |
| `frontend/pdv/js/pdv.js` | Passa `valor` / `vendaCodigo` ao `conduzirContinuidade` |
| `tests/tef/destaxa-pix11-qr-local-exibicao.test.js` | **novo** — testes Bloco C (sem TX real) |
| `docs/homologacao/tef/DESTAXA-PIX-11/evidencia-persistencia-qr-local.js` | Script de evidência JSON |
| `docs/homologacao/tef/DESTAXA-PIX-11/EVIDENCIA-QR-LOCAL-EXIBICAO.json` | Evidência gerada |
| `docs/homologacao/tef/DESTAXA-PIX-11/RELATORIO-QR-LOCAL-EXIBICAO.md` | Este relatório |

**Não alterados:** schema SQLite TEF, migrations, gates, allowlist, ledger, sessões, permits.

---

## 2. Evidência da persistência

- Chave: `pixQrLocalExibicao`
- Store: `%DB_DIR%\config\configuracoes.json` (Configurações Avançadas)
- Valores: `PINPAD` (padrão) \| `TELA_DO_COMPUTADOR`
- Ausente/inválido → `PINPAD`
- Evidência automatizada: `EVIDENCIA-QR-LOCAL-EXIBICAO.json` (`ok: true`)
  - gravar TELA → reler TELA
  - troca → PINPAD
  - inválido grava PINPAD
- UI: Configuração TEF → aba Operações → select “Local de exibição do QR Code PIX”
- Save: mesmo fluxo `salvarConfiguracaoTEF` → `tefConfigService.salvarConfiguracao` → `gravarPreferencia`

---

## 3. Evidência da leitura pelo PDV

1. Continuidade (`pdvTefContinuidade.obterLocalExibicaoQrPix`):
   - usa `contexto.pixQrLocalExibicao` se já vier no contexto;
   - senão `GET ${apiUrl}/tef/configuracao` e lê `data.pixQrLocalExibicao`;
   - falha/ausente → `PINPAD`.
2. Em ação QR (`COLETA` + `exibir_qr_tela`):
   - **PINPAD:** não chama `exibirQrPix`; mantém `resposta_continuidade: { displayAck: true }`.
   - **TELA_DO_COMPUTADOR:** chama `ModalTef.exibirQrPix` com payload DLL intacto (`pix_copia_cola` / `pix_qr_png_base64`) + valor + venda; depois o mesmo `displayAck`.
3. `pdv.js` encaminha `valor` e `vendaCodigo` (fallback: id da venda) no contexto da continuidade.
4. Cobertura: testes `PINPAD…NÃO abre modal` e `TELA…abre exibirQrPix` em `destaxa-pix11-qr-local-exibicao.test.js`.

---

## 4. Testes e resultados

Comando:

```bash
node --test tests/tef/destaxa-pix11-qr-local-exibicao.test.js
```

| Caso | Resultado |
| --- | --- |
| PINPAD como padrão | PASS |
| TELA_DO_COMPUTADOR (+ aliases) | PASS |
| Preferência persistida após “reinício” (reler JSON) | PASS |
| Configuração ausente/inválida → PINPAD | PASS |
| Troca entre as duas opções | PASS |
| QR inválido/incompleto | PASS |
| Fluxo aprovado (ack → resposta sucesso simulada) | PASS |
| Sem segundo `/tef/pagar` (só `/tef/continuar`) | PASS |
| UNKNOWN não oculta QR no bloco de fechar | PASS |
| Limitação Destaxa documentada no código/UI | PASS |

**Suite:** 10/10 pass (sem cobrança real).

Negado / timeout financeiro real: não executados (proibição de DLL/cobrança). Comportamento preservado pelo modal existente: QR some só em `CONFIRMED_SUCCESS|DENIED|CANCELLED|concluido`; UNKNOWN/timeout inconclusivo mantém modal.

---

## 5. Limitações remanescentes do Client Destaxa

- O CDS **não** possui API oficial para impedir a apresentação do QR no PinPad.
- A opção **PINPAD** significa: CDS **não abre** o canvas na tela do computador e preserva os acks do protocolo.
- A opção **TELA DO COMPUTADOR** significa: CDS **também** exibe o QR no PC (payload da DLL).
- **Não declarar exclusividade.** Se o Client Destaxa continuar pintando o PinPad, ambos podem coexistir até confirmação/suporte do fornecedor.
- Nenhum mecanismo fictício de “desligar PinPad” foi implementado.

---

## 6. Confirmação — fluxo financeiro inalterado

- Continuidade ainda usa a mesma chave / mesma transação / `POST /tef/continuar`.
- Não há novo `/tef/pagar` no branch de QR.
- Payload PIX da DLL não é reconstruído nem alterado.
- Gates, allowlist, permits, sessões e ledger não foram tocados nesta entrega.
- Nenhuma cobrança PIX real foi iniciada nesta sprint de preferência.

---

## Próximo passo

**Aguardar auditoria do Tech Lead** antes de qualquer homologação real com PinPad/DLL.

---

## ADENDO DESTAXA-PIX-12 (2026-12-08) — ajuste semântico

A Destaxa confirmou oficialmente:

1. `displayAck` é o comando do Client para exibir o QR no PinPad.
2. Com PinPad conectado, o QR é exibido nele.
3. A automação CDS **não** controla a exibição no PinPad.
4. A automação CDS controla **somente** se o QR **também** será exibido na tela do computador.

**Correção de linguagem (sem mudança de chave/valores internos):**

| Antes (PIX-11 UI) | Depois (PIX-12 UI) |
| --- | --- |
| “Local de exibição do QR Code PIX” | “Exibição adicional do QR Code no computador” |
| Opção `TELA DO COMPUTADOR` | Rótulo **PINPAD + COMPUTADOR** (`value` interno permanece `TELA_DO_COMPUTADOR`) |
| Texto com “exclusividade” | Removido; sem promessa de seleção exclusiva |

**Registro expresso:** o CDS controla somente a exibição adicional no computador. A exibição no PinPad é controlada pelo Client Destaxa.

Preferências já salvas (`pixQrLocalExibicao=PINPAD|TELA_DO_COMPUTADOR`) permanecem válidas. Detalhes e testes: `docs/homologacao/tef/DESTAXA-PIX-12/RELATORIO.md`.
