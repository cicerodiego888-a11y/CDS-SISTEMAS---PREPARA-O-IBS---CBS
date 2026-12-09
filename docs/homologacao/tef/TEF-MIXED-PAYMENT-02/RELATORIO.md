# TEF-MIXED-PAYMENT-02 — Isolamento absoluto dos itens não fiscais

**Prioridade:** Máxima  
**Escopo:** NFC-e / NF-e — segregação fail-closed antes de assinatura e transmissão  
**Restrições respeitadas:** NFC-e 1000007 intocada; sem SEFAZ; sem cobrança; sem migration/seed/commit.

---

## 1. Causa raiz (comprovada)

A NFC-e nº **1000007** (venda #39) saiu com `vNF = 2,99` e os produtos **159** (R$ 1,99) e **230** (R$ 1,00) porque:

1. O PDV calculava `distribuicao.itens` corretamente (F=1,00 / NF=1,99) e gravava só os **totais** no cabeçalho (`vendas.valor_fiscal` / `valor_nao_fiscal`).
2. **Não** aplicava `distribuicao.itens` em `dados.itens` antes de `persistirVendaAguardandoTefPdv`.
3. Em `VendaAguardandoTefService.persistirAguardandoTef`, ausência de `quantidade_fiscal` / `valor_fiscal` no item **promovia** quantidade/subtotal comerciais a fiscal:
   - `qFiscal = quantidade_fiscal ?? quantidade`
   - `vFiscal = valor_fiscal ?? subtotal`
4. Ambas as linhas em `vendas_itens` ficaram 100% fiscais.
5. O Motor Fiscal (`itemEntraNaNfce`) filtrava por `quantidade_fiscal > 0 && valor_fiscal > 0` — e **os dois** passavam.
6. `modeloTotais` (sem desconto) usa `vNF = Σ vProd` dos itens, **ignorando** o cabeçalho `valor_fiscal = 1,00`.

**Conclusão:** o gerador XML não “inventou” o item 159; ele consumiu linhas persistidas sem a parcela do Motor. O Motor Não Fiscal manteve o cabeçalho gerencial, mas a persistência TEF corrompeu a classificação por item.

---

## 2. Arquivos e funções responsáveis

| Papel | Arquivo | Função / trecho |
|-------|---------|-----------------|
| Origem (PDV) | `frontend/pdv/js/pdv.js` | Finalização: totais sem merge em `dados.itens` |
| Persistência TEF | `backend/services/vendas/VendaAguardandoTefService.js` | `persistirAguardandoTef` — fallback comercial→fiscal |
| Emissão NFC-e | `backend/services/fiscal/emissor.js` | `emitirPorVendaId` → `itemEntraNaNfce` → `buildNfceXml` |
| Builder NFC-e | `backend/services/fiscal/xmlBuilder.js` | `buildNfceXml` / `modeloTotais` |
| Emissão NF-e | `backend/services/fiscal/nfeEmissorVenda.js` | `emitirNfePorVendaId` |
| Builder NF-e | `backend/services/fiscal/xmlBuilderNfeVenda.js` | `buildNfeXml` / `itemEntraNaNfe` |

---

## 3. Correção implementada

### 3.1 Módulo compartilhado
`backend/services/fiscal/segregarItensFiscaisDocumento.js`

- `segregarItensParaDocumentoFiscal` — só parcela Motor (`quantidade_fiscal` + `valor_fiscal`) e veto de catálogo `produto_item_fiscal === 0`
- `assertConjuntoFiscalIsolado` — **fail-closed** pré-XML/assinatura:
  - item sem parcela fiscal / catálogo NF no conjunto → `ITEM_NAO_FISCAL_NO_CONJUNTO_FISCAL`
  - Σ itens ≠ cabeçalho (líquido ou bruto−desconto) → `FISCAL_ITENS_DIVERGEM_CABECALHO`
- `aplicarDistribuicaoNosItensComerciais` / `resolverParcelasMotorItemPersistencia` / `assertPersistenciaItensAlinhadaAoCabecalho`

### 3.2 PDV
Após o pré-cálculo, `dados.itens = aplicarDistribuicaoFiscalNosItensPdv(dados.itens, distribuicao.itens)`.

### 3.3 Persistência TEF
- Exige campos do Motor; **não** promove comercial a fiscal.
- Valida soma fiscal dos itens = `valor_fiscal` do cabeçalho antes do INSERT.

### 3.4 Caminhos de emissão
- NFC-e (`emissor.js`) e NF-e (`nfeEmissorVenda.js`): segregação + assert antes de numeração/XML.
- Builders `buildNfceXml` / `buildNfeXml`: assert fail-closed no payload.
- JOIN carrega `produto_item_fiscal` para veto de catálogo.

### 3.5 Motor Não Fiscal
Itens/valores gerenciais permanecem em `valor_nao_fiscal` / cabeçalho / recebimentos B; não entram no XML.

---

## 4. Testes A–H

Arquivo: `tests/fiscal/tef-mixed-payment-02-isolamento-nao-fiscal.test.js`

| Caso | Resultado |
|------|-----------|
| A — só fiscal | XML 1 item; vProd=vNF |
| B — só não fiscal | conjunto fiscal vazio; insert no fiscal bloqueia |
| C — mista 1+1 (ref. R$1 / R$1,99) | só fiscal; vNF=1,00; sem 1,99 / cProd 159 |
| D — vários F + NF | só F; total fiscal coerente |
| E — NF forçado no conjunto | `ITEM_NAO_FISCAL_NO_CONJUNTO_FISCAL` |
| F — caso 1000007 (linhas 100% F + header misto) | `FISCAL_ITENS_DIVERGEM_CABECALHO`; catálogo NF=0 veta |
| G/H — vProd/vNF + ausência NF no XML | 1 `<det>`; sem dados do NF |

Execução (offline): `node --test tests/fiscal/tef-mixed-payment-02-isolamento-nao-fiscal.test.js` — **pass**.

---

## 5. Evidência de isolamento

```
Comercial: R$ 2,99 (recebimento A+B conforme arquitetura)
Fiscal (XML): somente produto com parcela Motor → vProd=1,00 / vNF=1,00
Não fiscal: permanece fora de qualquer grupo do XML
Fail-closed: divergência header×itens ou item NF no conjunto → emissão bloqueada (sem assinatura/SEFAZ)
```

NFC-e **1000007** não foi cancelada, estornada nem retransmitida.

---

## 6. Confirmação fail-closed

Qualquer item não fiscal no conjunto fiscal, ou soma de `valor_fiscal` dos itens incompatível com o cabeçalho (exceto MODELO_BRUTO com desconto), **bloqueia** a operação com código explícito antes de assinar e transmitir.
