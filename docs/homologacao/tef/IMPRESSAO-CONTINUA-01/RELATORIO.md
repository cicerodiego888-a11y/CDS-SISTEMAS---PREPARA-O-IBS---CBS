# TEF-IMPRESSÃO-01 — Impressão contínua das vias TEF + DANFE

**Data:** 2026-12-18  
**Autorização:** proprietário do projeto  
**Tipo:** unificação de impressão (mesma impressora de cupom do PDV)

---

## Veredito

A impressão das vias TEF deixa de depender de **ESC/POS USB** separado e passa a usar a **impressora de cupom configurada no PDV** (Electron / `impressora_cupom`), na ordem:

1. Via do estabelecimento (lojista)  
2. Via do portador (cliente)  
3. DANFE NFC-e (**somente** após NFC-e autorizada)

Fila serializada por impressora; etapas já concluídas não são reimpressas em retry.  
**Impressão física em loja: não homologada nesta entrega** (apenas fixtures/mocks).

---

## Arquitetura escolhida

```text
CRT/PIX aprovado
  → ImpressaoContinuaTefDanfe.armarAposTef
       · recupera vias originais (POST /tef/transacao/:id/reimprimir)
       · se fiscal: aguarda NFC-e
       · se não fiscal: imprime loja → cliente já

NFC-e autorizada
  → imprimirDANFEFiscal (automático)
       · se sessão pendente: aposNfceAutorizada(htmlDanfe)
       · sequência: loja → cliente → DANFE (pula concluídas)

NFC-e rejeitada / sem itens fiscais
  → aposSemDanfeAutorizado → só vias pendentes

Mesma impressora: obterDeviceNameImpressoraCupom / electronAPI.imprimirDANFESilencioso
Backend /impressao/tef: fila + HTML térmico + Electron (sem escpos-usb)
REPRINT Config TEF: mesma rota /impressora de cupom
```

| Camada | Responsabilidade |
|---|---|
| `frontend/shared/js/impressaoContinuaTefDanfe.js` | Sessão pós-TEF, ordem, skip de concluídas, print Electron |
| `backend/services/impressao/filaImpressaoCupom.js` | Fila serial por `deviceName` (testável) |
| `backend/services/impressao/htmlViaTef.js` | Envelope HTML sem alterar texto da via |
| `backend/services/impressao/imprimirHtmlCupomElectron.js` | Print silencioso na impressora de cupom |
| `backend/rotas/impressao.js` | `/tef` reescrito para cupom Electron |

---

## Arquivos alterados

| Arquivo | Mudança |
|---|---|
| `frontend/shared/js/impressaoContinuaTefDanfe.js` | **Novo** — orquestração contínua |
| `frontend/pdv/index.html` | Carrega o script |
| `frontend/pdv/js/pdv.js` | Pós-aprovação TEF arma sessão; NFC-e falha → só vias |
| `frontend/shared/js/fiscalImpressao.js` | DANFE automático entra na sequência |
| `frontend/erp/js/configuracao_tef.js` | REPRINT físico na impressora de cupom |
| `backend/rotas/impressao.js` | Remove ESC/POS USB; fila + Electron |
| `backend/services/impressao/*` | Fila, HTML via, motor Electron |
| `tests/tef/tef-impressao-01-continua.test.js` | **Novo** — 11 critérios |

**Não alterado:** XML/assinatura NFC-e, DLL/NativeHost, REPRINT captura/classificação (01–10), CRT/PIX de autorização, banco oficial.

---

## Tratamento de falhas e recuperação

| Situação | Comportamento |
|---|---|
| Sem `impressora_cupom` | Pendência registrada; não marca sucesso |
| Falha no meio da sequência | Para; etapas anteriores ficam em `concluidas`; não reinicia do zero |
| Retry / `retomarPendencia` | Imprime só o que falta |
| Duas vendas | Fila por impressora impede intercalação |
| NFC-e rejeitada | Não imprime DANFE; vias TEF ainda podem sair |
| Callback Electron `sucesso: false` | Conta como falha (não só “comando enviado”) |

---

## Testes executados

```text
node tests/tef/tef-impressao-01-continua.test.js     → 11 ok
node tests/tef/destaxa-reprint-01-local.test.js       → 10 pass
node tests/tef/destaxa-cpf12-danfe-cpf-consumidor.test.js → 11 ok
```

Cobertura dos critérios 1–12 em fixture/código (ordem, PIX compatível via mesmo armamento, NFC-e rejeitada, falha/retry, concorrência, impressora cupom, REPRINT, cupom NF inalterado no motor, CPF DANFE regressão).

---

## Evidência visual (fixture)

Pasta: `evidencias/`

| Arquivo | Conteúdo |
|---|---|
| `sequencia-loja-cliente-danfe.html` | Três documentos na ordem (corte marcado) |
| `ordem.txt` | Ordem + impressora alvo |

**Impressora utilizada (código):** chave `impressora_cupom` / deviceName do caixa no PDV via `electronAPI.imprimirDANFESilencioso`.  
**Não** declarar papel impresso em loja a partir destes fixtures.

---

## Pendências de homologação física

1. Venda CRT real: conferir papel lojista → portador → DANFE na mesma térmica.  
2. PIX TEF: mesmas vias + DANFE quando fiscal.  
3. NFC-e rejeitada: só vias TEF no papel.  
4. Desligar impressora no meio: pendência + retry sem duplicar.  
5. REPRINT Config TEF (Portador/Lojista/Todos) na impressora de cupom.  
6. Cupom não fiscal e CPF no DANFE em smoke de loja.

---

## Restrições cumpridas

Sem TX financeira real, sem SEFAZ, sem migration, sem DLL/NativeHost, sem alteração de XML histórico, sem commit/push.
