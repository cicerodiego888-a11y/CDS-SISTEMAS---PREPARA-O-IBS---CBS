# TEF-59 — Auditoria PIX inconclusivo (somente leitura)

**Modo:** sem correção de código · sem TX · gate OFF  
**Gerado:** 2026-12-02T13:47Z  
**JSON:** `AUDITORIA-PIX-INCONCLUSIVO.json`

## Identificadores

| Campo | Valor |
|-------|--------|
| Venda | **105** (`VND-AGT-20261202103924-780`) |
| TEF | **19** (`pix_tef`, R$1,00) |
| Idempotency | `pdv-op-e7b23d21-cac7-4c27-adbf-8f302c894f3d` |
| operation_id / codigo_transacao | `op_2d743698f191_4d9617f63babcad1` |
| Sessão TEF-28 | `sessao_86236a12719949cd68de97b9` (ATIVA) |
| Slot | `TEF27-PIX` |
| Permit PAGAMENTO | `permit_03a2b39a817b67304e242a9a` **CONSUMED** @ 13:39:28.940Z |
| Permit DEVOLUCAO_PIX | `permit_b013e225a9fdea0f3bd2b1c6` ISSUED (não usado) |

## Estado atual (DB / ledger)

| Artefato | Estado |
|----------|--------|
| `tef_transacoes` 19 | `status=erro`, NSU/autorização/`codigo_resposta` **null**, `txid` ausente |
| Venda 105 | `aguardando_pagamento` / ABERTA / `tef_transacao_id=null` |
| `venda_pagamentos` | vazio |
| Slot PIX | `PAGAMENTO_EM_CURSO`, `tefTransacaoId=null`, resultado permit **null** |
| Lease | `MARCAR_INCONCLUSIVO` (`lease_48c74c10d67df74f`) |
| Gate | `DESTAXA_REAL_TRANSACTION_ENABLED` OFF |

## Linha do tempo (UTC)

| Hora | Evento |
|------|--------|
| 13:39:26.297 | Ledger: `slot.venda_vinculada` PIX → venda 105 |
| 13:39:26.7xx | NativeHost: `INIT_CLIENT` → `iniciaClientDestaxa` **00** (OK) |
| 13:39:26.7xx | NativeHost: `STATUS` |
| 13:39:28 | CDS: `INICIO` TEF-19 (persistida **antes** Adapter/DLL) |
| 13:39:28.940 | Ledger + log: permit PIX **CONSUMED** |
| 13:39:28.96–29.02 | NativeHost: `ENABLE_REAL` OK (**sem** TX_START) |
| 13:39:29 | CDS: `CICLO_CRT` com `passos:[]`, `continues:0` |
| 13:39:29 | CDS: `RETORNO` `DESTAXA_OPERACAO_NAO_PERMITIDA` — *“Ciclo CRT recusou operação PIX”* |
| 13:39:29 | `DECISAO_RETRY` → `TEF_UNKNOWN_NO_RETRY`, `financialState=UNKNOWN` |
| 13:39:29 | Lease inconclusivo |

## Chamada à DLL financeira?

| Chamada | Evidência |
|---------|-----------|
| `iniciaClientDestaxa` | **Sim** (init cliente) |
| `ENABLE_REAL` | **Sim** (habilitação IPC) |
| `iniciaTransacaoDestaxa` / TX_START | **Não** — ausente no observability; CICLO com `txStartExecutado` implícito falso / `passos:[]` |
| `continuaTransacaoDestaxa` | **Não** |
| `finalizaTransacaoDestaxa(0\|9)` | **Não** |
| NSU / TXID / E2E / comprovante | **Não** |

**Risco de cobrança PIX remota:** **baixo / não evidenciado**. Não há indício de TX financeira Destaxa nesta tentativa. Manter cautela administrativa no slot (permit consumido + lease inconclusivo), mas **não** há NSU/TXID que indique cobrança concluída.

## Por que a UI mostrou UNKNOWN / “Comunicação” amarela

1. Adapter/preparo aceitou PIX com permit TEF-28 (`OPERACOES_REAIS_SUPORTADAS` inclui PIX; tipagem TEF-28 OK no `DestaxaRealAdapter`).
2. Permit foi consumido e `ENABLE_REAL` rodou.
3. `executarCicloCrt` **não recebe** `deps.exceptionalPermit` do adapter (não é passado na chamada).
4. No caminho **Native Host** (`DestaxaHostBridge`), `getOrquestradorTransacao()` **não existe** → `permitCiclo` fica `null`.
5. Gate do ciclo: PIX só passa se `pixViaTef28` (permit com `tef28===true` e `operacao===PIX`). Com `permitCiclo` null → **`DESTAXA_OPERACAO_NAO_PERMITIDA`** **antes** de TX_START.
6. TefManager mapeia o retorno para `financialState: UNKNOWN` + `TEF_UNKNOWN_NO_RETRY` (política conservadora; `retryAllowed=false`).
7. Modal: Envio verde (INICIO/prep), Comunicação amarela (UNKNOWN/verificando), demais etapas sem resultado financeiro.

## Confrontação com `OPERACOES_REAIS_PERMITIDAS`

| Constante | Valor | Papel |
|-----------|--------|--------|
| `OPERACOES_REAIS_PERMITIDAS` | `['CRT']` | Allowlist do **gate global** env=1; PIX **não** entra |
| `OPERACOES_REAIS_SUPORTADAS` | `['CRT','PIX']` | PIX permitido **somente** via permit TEF-28 tipado |

A auditoria anterior (bloquear PIX antes da DLL se só CRT na allowlist global) **bate parcialmente** com o desenho: PIX não usa gate global; deveria usar TEF-28. Na prática, a tentativa **passou** do adapter/consumo do permit e foi **recusada no ciclo CRT** por falha de propagação do permit excepcional no host bridge — ainda **antes** de `iniciaTransacaoDestaxa`. Ou seja: bloqueio pré-TX ocorreu, porém **depois** de consumir o permit e após INIT/ENABLE_REAL.

## Botão “Cancelar tentativa”

- Chama `__pdvCancelarTentativaTef` → `POST /vendas/:id/liberar-forma-tef` (não DLL TX_START/EST).
- Para TEF em `erro` / negado, o backend pode liberar forma (`podeNovaCobranca`) **sem** estorno financeiro.
- Se o backend classificar como UNKNOWN/pendente, a UI **não** libera nova cobrança.
- **Não** desfaz sozinho o slot TEF-28 `PAGAMENTO_EM_CURSO` / permit `CONSUMED`.
- **Recomendação:** não usar o botão como “reconciliação financeira”; preferir fluxo administrativo de slot (análogo TEF-57) após confirmar ausência de TXID/NSU. Encerrar só a interface sem liberar cobranca duplicada se o lease/trava ainda bloquear.

## Causa técnica provável

**Defeito de integração (não cobrança Destaxa):** o ciclo CRT no processo CDS não enxerga o permit TEF-28 PIX já consumido quando a bridge é Native Host (`exceptionalPermit` não injetado em `executarCicloCrt` + ausência de `getOrquestradorTransacao` no HostBridge), resultando em recusa local `DESTAXA_OPERACAO_NAO_PERMITIDA` sem TX_START.

## Recomendação segura (sem implementar nesta sprint)

1. **Não** iniciar nova cobrança PIX no mesmo slot até reconciliação administrativa do `TEF27-PIX` (CONSUMED / PAGAMENTO_EM_CURSO).
2. Tratar TEF-19 como **falha pré-TX / operação não iniciada na adquirente** para fins de cobrança (sem NSU/TXID), mas manter trilha e lease até liberação oficial do slot.
3. Sprint futura: passar `exceptionalPermit` para `executarCicloCrt` e/ou alinhar HostBridge ao contrato `obterPermitExcepcional` — **fora do escopo TEF-59**.
4. Não ligar gate global; não clicar PinPad; não FINALIZE 0/9 “para limpar”.

## Veredito

| Pergunta | Resposta |
|----------|----------|
| Houve TX financeira Destaxa? | **Não evidenciada** |
| Classificação segura da cobrança | Sem cobrança remota comprovada; CDS permanece **UNKNOWN/erro** por política |
| Slot | **Bloqueado** até admin (como crédito pré-TEF-57) |
| Corrigir código agora? | **Não** (sprint somente leitura) |
