# Matriz de evidências — Sprint 51.73

**Data:** 2026-12-06  
**Regra:** só prova localizada no repositório. Ausência = AUSENTE (não inventar).

Legenda de situação:

| Situação | Significado |
| --- | --- |
| PRONTA | Artefato versionado utilizável na revisão |
| PARCIAL | Existe, mas insuficiente para o formulário |
| AUSENTE | Não localizado |
| BLOQUEADA_DESTAXA | Depende de resposta escrita D-02…D-09 |
| SO_TESTE | Só teste isolado / código — não fecha item do formulário |

Tipos: **O** = operacional · **T** = teste isolado · **D** = documental

Caminhos relativos a `docs/homologacao/tef/` salvo quando indicado `tests/…`.

---

## A. Pendências formais D-02…D-09

| Requisito | Prova encontrada | Localização | Tipo | Situação |
| --- | --- | --- | --- | --- |
| D-01 Roteiro oficial | Transcrição do formulário autenticado | `SPRINT-51.71/ROTEIRO-OFICIAL.md` | D | PRONTA |
| D-02 Formato `transacao_data` EST | Texto pronto para envio; sem resposta Destaxa | `SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md` §1; `SPRINT-51.71/MATRIZ-PENDENCIAS.md` | D | BLOQUEADA_DESTAXA |
| D-03 Entrada EST + coleta 99 + retornos | Idem; material local diverge | Mesmos arquivos + menção RTF/`docs/06` na matriz 51.71 | D | BLOQUEADA_DESTAXA |
| D-04 PRE parâmetros | Idem; só constante/código no material 1.83 | `PENDENCIAS-FORMAIS-DESTAXA.md` §2 | D | BLOQUEADA_DESTAXA |
| D-05 Captura independente | Idem; sem operação de captura no material 51.70 | `PENDENCIAS-FORMAIS-DESTAXA.md` §3 | D | BLOQUEADA_DESTAXA |
| D-06 PIX DLL 1.83 | Idem; PIX PDV fora desta linha | `PENDENCIAS-FORMAIS-DESTAXA.md` §4 | D | BLOQUEADA_DESTAXA |
| D-07 CPF PinPad | Idem | `PENDENCIAS-FORMAIS-DESTAXA.md` §5 | D | BLOQUEADA_DESTAXA |
| D-08 Multi-transação | Idem | `PENDENCIAS-FORMAIS-DESTAXA.md` §6 | D | BLOQUEADA_DESTAXA |
| D-09 Sequencial diário | Idem; nenhum contador criado | `PENDENCIAS-FORMAIS-DESTAXA.md` §7 | D | BLOQUEADA_DESTAXA |
| Protocolo de envio D-02…D-09 | Data/canal/protocolo arquivados | — | D | AUSENTE |
| CNPJ no texto de envio | Placeholder `[PREENCHER PELA EMPRESA]` | `PENDENCIAS-FORMAIS-DESTAXA.md` | D | AUSENTE |

Testes do roteiro travados por cada D (já na 51.72):  
D-02/D-03 → 08(estorno), 09, 10 · D-04 → 11 · D-05 → 12 · D-06 → 05, 07, 10, 16, 17 · D-07 → 24 · D-08 → 06, 07, 13, 14 · D-09 → critério 3 transversal.

---

## B. NSU / comprovantes (teste 01 — Débito)

| Requisito | Prova encontrada | Localização | Tipo | Situação |
| --- | --- | --- | --- | --- |
| NSU **2338** (venda 66 / TEF 3) | Relatório + JSON de execução; `finaliza(0)` posterior | `SEGUNDA-TENTATIVA/RELATORIO-EXECUCAO.md`; `SEGUNDA-TENTATIVA/venda-http-resultado.json`; `SEGUNDA-TENTATIVA/estado-final-db.json`; `SPRINT-51.47/RELATORIO-EXECUCAO.md`; `SPRINT-51.47/resultado-execucao.json`; `SPRINT-51.47/auditoria-fases.jsonl`; `SPRINT-51.50/RELATORIO.md`; `SPRINT-51.61/precheck.json`; `SPRINT-51.43/diag-f0-detalhe.json` (log V$Pague) | O | PARCIAL |
| Comprovantes NSU 2338 | Texto 1ª/2ª via no payload Destaxa; len 1057 documentado; **sem** PDF/PNG | `SEGUNDA-TENTATIVA/venda-http-resultado.json` (`transacao_comprovante_1via`/`2via`); lens em `SPRINT-51.47/resultado-execucao.json` e `SPRINT-51.50/RELATORIO.md` | O | PARCIAL |
| NSU **2348** (venda 67 / TEF 4) | Diagnóstico + relatório; `CONFIRMED_SUCCESS` / `00` | `SPRINT-51.53/RELATORIO.md`; `SPRINT-51.53/diag-raw.json`; `SPRINT-51.61/precheck.json` | O | PARCIAL |
| Comprovantes NSU 2348 | Trecho de via no `payload_head` do log RETORNO; lens 1057/1057 | `SPRINT-51.53/diag-raw.json`; `SPRINT-51.53/RELATORIO.md` | O | PARCIAL |
| Via impressa anexável (print/PDF) | — | — | O | AUSENTE |
| NSU **2349** / 3ª–5ª CRT | Citado em enunciados; sem artefato | Menção em `SPRINT-51.72/RELATORIO.md` / `MATRIZ-PRONTIDAO.md` | — | AUSENTE |
| Cinco débitos com valores distintos | Gate só R$ 1,00; só 2 NSUs | `SPRINT-51.72/MATRIZ-PRONTIDAO.md` §4 | D/O | AUSENTE |
| Literal CRT débito (código) | Suíte automatizada | `tests/tef/mrt-50-73-crt-literal-debito.test.js` | T | SO_TESTE |

---

## C. Logs Destaxa / CDS (amostra existente)

| Requisito | Prova encontrada | Localização | Tipo | Situação |
| --- | --- | --- | --- | --- |
| Log V$Pague NSU 2338 | Linha INFO com nsu 2338 / auth 211139 | `SPRINT-51.43/diag-f0-detalhe.json` | O | PARCIAL |
| Auditoria fases TX3 | JSONL precheck/execução | `SPRINT-51.47/auditoria-fases.jsonl` | O | PARCIAL |
| Log RETORNO TX4 | Payload aprovado NSU 2348 | `SPRINT-51.53/diag-raw.json` | O | PARCIAL |
| Pacote log completo homologação multi-dia | Espalhado por pastas de sprint; sem índice único “formulário” | Várias pastas `SPRINT-51.*` / `TEF-DESTAXA-*` | O | PARCIAL |

---

## D. Testes isolados relevantes (não fecham formulário)

| Requisito / tema | Prova | Localização | Tipo | Situação |
| --- | --- | --- | --- | --- |
| Credencial cancelamento admin | Suíte | `tests/tef/tef-51-67-protecao-admin-cancelamento.test.js` | T | SO_TESTE |
| Classificação timeout/recusa/rede | Código + menção 51.72 | `destaxa` policies / `tefFinancialSafetyPolicy` (via matriz 51.72) | T/D | SO_TESTE |
| Recovery ops externas | Unitários | `tests/tef/tefExternalOperationRecovery.test.js`; `tefExternalOperationGuard.test.js` | T | SO_TESTE |

---

## E. Prints e vídeos

| Requisito | Prova encontrada | Localização | Tipo | Situação |
| --- | --- | --- | --- | --- |
| Print/vídeo teste 08 (credencial) | — | Busca `docs/homologacao/tef/**/*.{png,jpg,mp4,webm,pdf}` = **0 arquivos** | O | AUSENTE |
| Vídeo PinPad / timeout / Client / rede / negada (15, 18–21) | — | Idem | O | AUSENTE |
| Print vias impressas 2338/2348 | — | Idem (só texto em JSON) | O | AUSENTE |

---

## F. Quadro resumido dos 25 testes (herdado 51.72 + evidência 51.73)

| Nº | Nome | Evidência localizada agora | Situação formulário |
| ---: | --- | --- | --- |
| 01 | Débito | 2 NSUs (2338, 2348) + vias em JSON | PARCIAL |
| 02 | Débito pré-datado | Nenhuma | AUSENTE |
| 03 | Crédito à vista | Nenhuma | BLOQUEADA (gate) |
| 04 | Crédito parcelado | Nenhuma | BLOQUEADA (gate/campos) |
| 05 | PIX DLL | Nenhuma | BLOQUEADA_DESTAXA (D-06) |
| 06 | Venda múltipla cartão | Nenhuma | BLOQUEADA_DESTAXA (D-08) |
| 07 | Múltiplos pagamentos cartão+PIX | Nenhuma | BLOQUEADA_DESTAXA (D-06/D-08) |
| 08 | Credencial cancelamento | Só teste isolado; sem print/vídeo; estorno bloqueado | PARCIAL / BLOQUEADA_DESTAXA |
| 09 | Estorno cartão | Nenhuma execução | BLOQUEADA_DESTAXA (D-02/D-03) |
| 10 | Estorno PIX | Nenhuma | BLOQUEADA_DESTAXA |
| 11 | Pré-autorização solicitar | Nenhuma | BLOQUEADA_DESTAXA (D-04) |
| 12 | Pré-autorização capturar | Nenhuma | BLOQUEADA_DESTAXA (D-05) |
| 13 | Múltiplos cartões / fechamento | Nenhuma | BLOQUEADA_DESTAXA (D-08) |
| 14 | Múltiplos cartões / rede | Nenhuma | BLOQUEADA_DESTAXA (D-08) |
| 15 | Timeout leitura cartão | Classificação em código; sem execução filmada | PARCIAL / AUSENTE evidência |
| 16 | Timeout QR | Nenhuma | BLOQUEADA_DESTAXA (D-06) |
| 17 | Cancelar leitura QR | Nenhuma | BLOQUEADA_DESTAXA (D-06) |
| 18 | Falha PinPad | Código parcial; sem evidência física; valor R$ 100 vs gate R$ 1 | PARCIAL / AUSENTE |
| 19 | Falha Client | Código parcial; sem evidência física | PARCIAL / AUSENTE |
| 20 | Falha conectividade | Código parcial; sem evidência física | PARCIAL / AUSENTE |
| 21 | Venda negada | Código parcial; sem evidência física | PARCIAL / AUSENTE |
| 22 | Reimprimir último | Não suportado no CDS | AUSENTE |
| 23 | Reimprimir específico | Não suportado no CDS | AUSENTE |
| 24 | Coleta CPF | Nenhuma | BLOQUEADA_DESTAXA (D-07) |
| 25 | Desfazimento sem confirmação | Ciclo confirma `finaliza(0)`; sem cenário de desistência | AUSENTE |

**Pronto para marcar “Sim” no formulário:** nenhum dos 25.
