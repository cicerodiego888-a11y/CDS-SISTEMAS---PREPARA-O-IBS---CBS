# TEF-55 — Diagnóstico: slot crédito vinculado à venda 99

**Modo:** somente leitura · sem TX_START / pagamento / EST / SEFAZ · gate OFF  
**Gerado:** 2026-12-02T12:51Z  
**Evidência JSON:** `DIAGNOSTICO-SLOT-CREDITO-VENDA99.json`

## Veredito

O vínculo `TEF27-CREDITO → venda 99` é **válido e intencional** (evento `slot.venda_vinculada` às 12:47:25Z).  
**Não houve** chamada financeira nesta tentativa: permit permanece `ISSUED`, sem `tef_transacoes` para a venda 99, sem TX_START.  
O aviso do PDV é o bloqueio `TEF28_VENDA_DIVERGENTE` (venda atual ≠ 99), não um vínculo residual indevido pós-TEF-54.

## Estados encontrados

| Item | Estado |
|------|--------|
| Sessão | `sessao_aeadb3fe73162ea8c46609dd` **ATIVA** |
| Slot `TEF27-CREDITO` | `PRONTO_PAGAMENTO`, `vendaId=99`, `tefTransacaoId=null` |
| Permit PAGAMENTO | `permit_f5bb9a3e8d0f10382968e608` **ISSUED** (mesmo da reemissão TEF-54) |
| Permit EST crédito | `permit_aa7213a8b6f0f27f9b11721e` ISSUED |
| Encerramento TEF-54 (histórico) | venda 97 / TEF-17 / permit antigo `…da0a25…` arquivado |
| Venda 99 | `aguardando_pagamento` / `ABERTA` / R$1 crédito / `tef_transacao_id=null` |
| `venda_pagamentos` 99 | vazio |
| `tef_transacoes` venda 99 | **nenhuma** |
| Crédito `pendente` no DB | nenhum |
| TX_START / CICLO_CRT venda 99 | **ausente** |
| Gate global | OFF |

## Linha do tempo (ledger)

1. TEF-54 encerrou crédito 97 e reemitiu `permit_f5bb9a3e8d0f10382968e608` → `AGUARDANDO_VINCULO`
2. `2026-12-02T12:47:25.319Z` — `slot.venda_vinculada` **CREDITO → 99** → `PRONTO_PAGAMENTO`
3. Tentativa posterior no PDV com **outra** venda → mensagem “já vinculado à venda #99…”
4. Modal “Pagamento TEF não iniciado” = `autorizacaoNaoIniciada` (pré-CRT; coerente com ausência de TX)

## Causa raiz

1. Fluxo TEF-28 vinculou one-shot o slot de crédito à venda 99 (comportamento esperado).
2. O PDV, em `PRONTO_PAGAMENTO`, só aceita a **mesma** `vendaId`; divergência → `TEF28_VENDA_DIVERGENTE` + texto “Use essa venda ou reative a sessão.” (`pdvTef28Homologacao.js`).
3. Não há estado financeiro inconclusivo na venda 99 (permit não consumido; sem linha TEF).

## Mensagem “reative a sessão”

| Opção | Adequação |
|-------|-----------|
| Continuar com a **venda 99** | Correta se a homologação de crédito for esta venda |
| **Reativar sessão** (encerrar + ativar TEF-28) | Correta **somente** se abandonar a 99; revoga permits ISSUED e emite novos — **não** reutiliza permit antigo CONSUMED da TEF-17 |
| Desvincular “na mão” / UPDATE em tabela | **Proibido** |

Não é vínculo residual indevido do TEF-54: o TEF-54 deixou o slot em `AGUARDANDO_VINCULO` sem venda; a 99 foi vinculada depois, de forma auditada.

## Correção mínima proposta (não implementada nesta sprint)

**Operacional (imediato, sem código):**
1. Impedir novas tentativas financeiras até o operador decidir: **usar venda 99** ou **abandonar e reativar sessão TEF-28**.
2. Se usar 99: seguir TEF-53 (Sim/Não) com o permit ISSUED atual — ainda não consumido.
3. Se abandonar 99: `POST /homologacao-tef28/encerrar` + `ativar` (frase oficial); criar venda **nova** (≠ 97, ≠ 99 se política de não reuso for estendida).

**Produto (sprint futura, se desejado):**
- Serviço admin auditável “desvincular slot PRONTO_PAGAMENTO sem TEF/permit CONSUMED” (só com confirmação explícita e evidência `dll_chamada=false`), em vez de exigir reativação completa da sessão.
- Opcional: incluir venda 99 em `IDS_PROIBIDOS` **após** abandono oficial, analogamente à 97.

**Não fazer agora:** desbloqueio automático, reuso do permit CONSUMED da TEF-17, UPDATE direto em DB/ledger sem fluxo oficial.
