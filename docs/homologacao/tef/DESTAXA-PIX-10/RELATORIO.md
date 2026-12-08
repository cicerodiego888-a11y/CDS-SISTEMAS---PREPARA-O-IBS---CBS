# DESTAXA-PIX-10 — Reconciliar falha venda 18 e preparar nova tentativa

**Data:** 2026-12-08  
**Cursor:** sem cobrança nesta preparação

## Resultado

| Campo | Valor |
| --- | --- |
| TEF `#8` (venda 18) | `nao_realizada` / `09` / sem NSU |
| Nova sessão | `sessao_31c40d79cfd08d83134ac4e3` **ATIVA** |
| Novo permit | `permit_ac8faf9b0b5c2ed5217cf9d7` **ISSUED** |
| Nova venda | **20** / `VND-PIX10-20261208161915` |
| Slot | `TEF27-PIX` → `PRONTO_PAGAMENTO` |
| Popup “reutilizar venda” | **Removido** do fluxo automático |

## PDV

1. Reiniciar ERP/PDV.
2. **PIX-07 · Venda 20** → PIX R$ 1,00 → TEF-53.
3. Não deve mais aparecer o confirm de reuso a cada tentativa.

## Homologação PIX real (resultado)

| Campo | Valor |
| --- | --- |
| TEF `#9` | **aprovado** · NSU `27105` |
| Venda **20** | **concluida** / **quitada** |
| Bug UI | Modal “Continuar venda” ficava atrás do modal TEF — **corrigido** (não abre mais após aprovação) |
| Recuperação | `concluir-venda-20-apos-aprovacao.js` (só quitação comercial; sem nova cobrança) |
