# AUDITORIA — Impressão das vias TEF Destaxa

**Data:** 2026-12-18  
**Tipo:** somente leitura (código)  
**Escopo:** fluxo normal de venda após CRT/PIX Destaxa × DANFE NFC-e × reimpressão REPRINT-01…10  
**Não executado:** transação financeira, impressão física real, alteração de código/banco/fluxo fiscal

---

## Veredito

O fluxo normal **tenta imprimir as duas vias TEF** logo após a aprovação (`POST /api/impressao/tef` com `tipo: 'todos'`), **antes** de confirmar a venda e de emitir/imprimir a NFC-e.

Isso **não** prova que as vias saem na impressora: a chamada ignora falha HTTP no PDV; o backend depende de **ESC/POS USB** (`escpos-usb`), caminho distinto do DANFE (Electron / impressora de cupom). Sem evidência de campo nesta auditoria, as vias **não** são classificadas como “impressas e comprovadas”.

O DANFE NFC-e é documento **separado**, impresso depois da autorização fiscal (`imprimirDANFEFiscal`).

---

## 1. Onde as duas vias são recebidas (CRT)

| Origem Destaxa | Campo bruto |
|---|---|
| Retorno `00` do ciclo CRT | `transacao_comprovante_1via` / `transacao_comprovante_2via` |

Extração e classificação semântica:

- `backend/services/tef/destaxa/destaxaProtocolo.js` → `extrairEvidenciasRetorno00` / `classificarViasComprovanteDestaxa` (REPRINT-09)
- Associação: rótulos “Via Cliente” / “Via Estabelecimento” quando inequívocos; senão fallback **1via → cliente**, **2via → loja**
- Mapeamento CDS: `comprovanteCliente` (portador) e `comprovanteLoja` (estabelecimento)

Persistência **antes** do `FINALIZE(0)`:

- `DestaxaRealAdapter._persistirEvidenciasRetorno00`
- Colunas `tef_transacoes.comprovante_cliente` / `comprovante_estabelecimento` (**criptografadas** via `tefRepository`)
- Cópia bruta também em `payload_retorno.evidenciasDestaxa00.transacao_comprovante_*`

Espelho comercial na confirmação da venda:

- `venda_pagamentos.tef_comprovante_cliente` / `tef_comprovante_estabelecimento`  
  (`VendaAguardandoTefService` no fechamento TEF)

---

## 2. Chamada de impressão no fluxo normal

Arquivo: `frontend/pdv/js/pdv.js` → `processarPagamentoTEF`

Após desfecho aprovado (cartão **ou** PIX TEF):

```text
POST /api/impressao/tef
body: { transacaoId, tipo: 'todos' }
```

Características:

- Disparada **imediatamente** após aprovação TEF (toast “aprovado”)
- **Antes** de `confirmar-tef` / quitação / NFC-e / DANFE
- `try/catch` engole erro de rede; **não** lê `response.ok` — falha de impressão **não bloqueia** a venda
- Log: `Comprovante TEF enviado para impressão (vinculado à TX).` mesmo sem garantia de sucesso HTTP

Backend: `backend/rotas/impressao.js` → `POST /tef`

1. Exige contexto autenticado da instalação (REPRINT-03)
2. Recupera vias via `tefService.reimprimirPagamento` → `DestaxaRealAdapter.reimprimirComprovante` (persistência local, **sem DLL**)
3. Monta ESC/POS: título `COMPROVANTE TEF` → bloco `VIA CLIENTE` → bloco `VIA ESTABELECIMENTO` → `cut`
4. Abre dispositivo `escpos.USB()` — **não** usa `impressora_cupom` do Electron nem `CupomPrintPolicy`

---

## 3. Ordem relativa à finalização e à NFC-e

```text
1. Persistência venda aguardando TEF
2. POST /tef/pagar (CRT ou PIX) → captura vias → grava tef_transacoes
3. PDV: POST /impressao/tef tipo=todos     ← tentativa vias TEF
4. confirmar-tef / fechamento sequencial
5. Emissão NFC-e (se fiscal)
6. imprimirDANFEFiscal (automático se autorizada)
```

DANFE e vias TEF são pipelines distintos (HTML térmico/Electron vs ESC/POS USB).

---

## 4. Dependências (config / impressora / modalidade)

| Fator | Efeito |
|---|---|
| Impressora USB ESC/POS detectável por `escpos-usb` | Sem ela, `/impressao/tef` tende a 500; venda segue |
| Config `impressora_cupom` (Electron) | Usada no DANFE / cupom não fiscal — **não** na rota TEF |
| Modalidade CRT (débito/crédito) | Mesmo caminho de impressão pós-aprovação |
| Modalidade PIX TEF | **Mesmo** `POST /impressao/tef` com `tipo: 'todos'` após aprovação; QR PIX no modal é só continuidade, não substitui vias |
| Flag de “desligar impressão TEF automática” | **Não encontrada** no PDV — sempre tenta se há `transacaoId` |
| Auth / instalação | Sem token/contexto válido, impressão recusada |

---

## 5. Comparação com REPRINT-01 … REPRINT-10

| Item | Fluxo normal (venda) | Reimpressão (Config TEF) |
|---|---|---|
| Fonte das vias | `tef_transacoes` (já gravadas no CRT/PIX) | Mesma persistência local |
| DLL Destaxa | Não na impressão | Não (REPRINT-01) |
| Entrada UI | Automática pós-`/tef/pagar` | Aba Reimpressão: Data + NSU + Valor (REPRINT-02) |
| Pré-visualização | Não | Sim — tela (REPRINT-06); botões Portador / Lojista / Todos |
| Impressão física | `POST /impressao/tef` `tipo: todos` | Mesma rota; operador escolhe `cliente` / `loja` / `todos` |
| Segurança | Token + vínculo TX | REPRINT-03 (contexto instalação; texto do cliente não autoriza) |
| Classificação vias | REPRINT-09 na captura | REPRINT-09/10 na leitura (sem regravar) |
| NSU na UI reprint | — | REPRINT-10 (disponibilidade semântica) |

Conclusão da comparação: a **reimpressão** reutiliza o mesmo serviço de impressão física; no fluxo normal a escolha é fixa (`todos`) e sem preview.

Artefatos de teste (isolados): `tests/tef/destaxa-reprint-01` … `10` (sem impressora real obrigatória nos asserts de contrato).

---

## 6. PIX × cartão

| Aspecto | Cartão (CRT) | PIX TEF |
|---|---|---|
| Ciclo nativo | CRT (TX_*) | Fluxo PIX próprio (QR / continuidade) |
| Persistência de vias | Mesmos campos `comprovante_*` quando Destaxa devolve 1via/2via | Mesmos campos, se presentes no retorno |
| Impressão automática | `tipo: 'todos'` | **Idêntica** — não há ramo “só DANFE” para PIX |
| Confusão de documentos | DANFE ≠ vias TEF | Idem; QR PIX no modal ≠ comprovante impresso |

Não há tratamento de impressão PIX que desvie para outro endpoint; o risco de confundir com cupom fiscal é de produto/operação, não de código misturando templates.

---

## 7. Classificação por via

### Via do portador (`comprovante_cliente` / 1ª via)

| Estado | Classificação |
|---|---|
| Capturada do retorno Destaxa | **Sim** (quando presente no `00`) |
| Persistida | **Sim** (`tef_transacoes`, espelho em `venda_pagamentos` na confirmação) |
| Enviada para impressão (código) | **Sim** — incluída em `tipo: 'todos'` no fluxo normal |
| Impressa e comprovada | **Não declarado** — sem evidência de campo nesta auditoria; depende de ESC/POS USB e de sucesso HTTP não verificado pelo PDV |
| Disponível para reimpressão | **Sim** — Config TEF → Portador / Todos |

### Via do estabelecimento (`comprovante_estabelecimento` / 2ª via)

| Estado | Classificação |
|---|---|
| Capturada | **Sim** (quando presente) |
| Persistida | **Sim** |
| Enviada para impressão (código) | **Sim** — mesmo POST `todos` |
| Impressa e comprovada | **Não declarado** (mesmas ressalvas) |
| Disponível para reimpressão | **Sim** — Lojista / Todos |

### DANFE NFC-e (referência)

| Estado | Classificação |
|---|---|
| Documento | Cupom fiscal auxiliar — **não** é via TEF |
| Impressão no fluxo normal | **Sim**, após NFC-e autorizada (`imprimirDANFEFiscal`) |
| Confundir com vias TEF | Não no código; documentos e rotas separados |

---

## 8. Conclusão objetiva

| Pergunta | Resposta (código) |
|---|---|
| O fluxo normal imprime só o DANFE? | **Não exclusivamente.** Há tentativa explícita de imprimir **as duas vias TEF** após a aprovação. |
| As duas vias são enviadas à impressão? | **Intenção: sim** (`tipo: 'todos'`). |
| Há prova de impressão física bem-sucedida? | **Não** nesta auditoria. |
| Se a impressora TEF USB falhar, a venda/NFC-e/DANFE continuam? | **Sim** — falha de impressão TEF é não bloqueante. |
| Reimpressão Destaxa | Independente; lê persistência local; mesma rota física `/impressao/tef`. |

**Síntese:** o desenho do fluxo normal **não** se limita ao cupom fiscal: após CRT/PIX aprovado, o PDV solicita impressão das **duas vias** e, mais tarde, o DANFE. Declarar que “as vias saem na impressora da loja” exige evidência operacional (papel/USB), fora do escopo desta leitura.

---

## Fontes principais

| Arquivo | Papel |
|---|---|
| `frontend/pdv/js/pdv.js` | `processarPagamentoTEF` → `/impressao/tef`; depois DANFE em `processarFiscalPosPagamentoPosVenda` |
| `backend/rotas/impressao.js` | ESC/POS USB das vias |
| `backend/services/tef/destaxa/destaxaProtocolo.js` | Captura/classificação 1via/2via |
| `backend/services/tef/adapters/DestaxaRealAdapter.js` | Persistência 00 + `reimprimirComprovante` |
| `frontend/erp/js/configuracao_tef.js` | Preview + reimpressão física (REPRINT) |
| `backend/services/vendas/VendaAguardandoTefService.js` | Espelho das vias em `venda_pagamentos` |

---

## Limitações desta auditoria

- Sem TX real, sem abrir impressora, sem inspecionar logs de loja.
- Não valida se `escpos-usb` encontra hardware no PDV desta instalação.
- Não altera nem recomenda mudança de código neste documento.
