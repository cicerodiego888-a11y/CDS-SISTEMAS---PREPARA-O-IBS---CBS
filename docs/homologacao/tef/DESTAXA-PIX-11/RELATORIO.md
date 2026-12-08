# DESTAXA-PIX-11 — Liberar PIX até segunda ordem (multi-teste)

**Data:** 2026-12-08  
**Pedido PO:** deixar liberado até segunda ordem para vários testes

## Estado atual

| Campo | Valor |
| --- | --- |
| Loop multi-teste | **ATIVO** (`destaxaPixLoopHomologacao.js`) |
| Venda pronta | **22** / `VND-PIXLOOP-20261208163135` |
| Slot | `TEF27-PIX` → `PRONTO_PAGAMENTO` |
| Permit | `permit_fff914bca6eea8da7fe0c2c4` **ISSUED** |
| Sessão anterior (venda 20) | Encerrada (saiu de `PRONTO_REVERSAO`) |

## Comportamento

1. Após cada **PIX quitado**, o backend rearma sozinho: nova sessão + permit + venda R$ 1,00 + ALVO PIX-07.
2. Desligar o loop: `DESTAXA_PIX_LOOP_HOMOLOGACAO=0` ou `setLoopAtivo(false)`.
3. Liberação manual: `node docs/homologacao/tef/DESTAXA-PIX-11/liberar-e-preparar.js`

## PDV

1. **Reiniciar ERP/PDV e o backend** (hook do loop).
2. **PIX-07 · Venda 22** → PIX R$ 1,00 → TEF-53.
3. Depois de cada aprovação: aguarde o rearme e **reinicie o PDV** para carregar a nova venda do botão PIX-07.
