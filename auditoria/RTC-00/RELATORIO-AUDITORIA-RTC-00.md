# RTC-00 — Diagnóstico de preparação do CDS Sistemas para a Reforma Tributária 2027

**Tipo:** auditoria exclusivamente de leitura.  
**Data da leitura:** 2026-11-29.  
**Escopo:** modelo fiscal, motor de cálculo, NF-e 55, NFC-e 65, persistência, Split Payment e monitor.  
**Método:** evidência em arquivo, função, tabela, campo ou teste. O que não foi localizado no código está classificado como **AUSENTE** ou **NÃO CONFIRMADO**.

Nenhum código de produção, banco oficial, migration ou documento fiscal foi alterado ou transmitido nesta auditoria.

---

## A. Resumo executivo

O CDS **não está preparado** para calcular, persistir, emitir ou recolher IBS, CBS e Imposto Seletivo (IS) em 2027.

O que existe hoje é um motor fiscal operacional de **ICMS (Simples Nacional), PIS e COFINS em valor zero na saída**, mais a separação comercial **estoque fiscal × estoque não fiscal**. Essa separação não é cálculo de tributo.

A Reforma Tributária do Consumo aparece **somente declarada** nos schemas XSD opcionais da NF-e (`IBSCBS`, `IS`, `IBSCBSTot`, `ISTot`, `cClassTrib`, `gIBSUF`, `gIBSMun`, `gCBS`). Nenhum arquivo JavaScript do backend, frontend ou testes referencia esses grupos. Os builders que geram o XML de venda não os incluem. O parser de entrada não os lê. As tabelas de produto, item de venda, totais e pagamento não têm colunas para eles.

Consequência prática: **não há base segura para iniciar emissão, Split Payment ou monitor de recolhimento**. A primeira sprint precisa nascer fora do XML e fora da SEFAZ: contrato de cálculo isolado e campos aditivos, com regressão obrigatória do `ICMSTot` atual.

| Frente | Estado real |
| --- | --- |
| IBS estadual / municipal | Declarado no XSD. Ausente no código e no banco. |
| CBS | Declarado no XSD. Ausente no código e no banco. |
| Imposto Seletivo | Declarado no XSD. Ausente no código e no banco. |
| CST IBS/CBS e cClassTrib | Declarados no XSD. Ausentes no cadastro e no fluxo. |
| Cálculo de saída NFC-e / NF-e venda | Implementado para totais comerciais e CSOSN. ICMS/PIS/COFINS de saída saem zerados ou não tributados. |
| Persistência do imposto por item | Ausente para qualquer tributo calculado na venda. |
| Split Payment (recolhimento) | Ausente. Pagamento e TEF existem; não segregam imposto. |
| Monitor IBS/CBS | Ausente. O fechamento fiscal do dia monitora saldo fiscal × não fiscal e NFC-e, não tributo esperado × recolhido. |

---

## B. Matriz de funcionalidades

Legenda de status: **IMPLEMENTADA**, **PARCIAL**, **DECLARADA** (schema/biblioteca sem uso operacional), **AUSENTE**, **NÃO CONFIRMADO**.

### B.1 Modelo fiscal RTC

| Funcionalidade | Status | Arquivo / função | Evidência | Risco |
| --- | --- | --- | --- | --- |
| IBS estadual (`gIBSUF`, `vIBSUF`) | DECLARADA | `backend/schemas/nfe_v4.00/DFeTiposBasicos_v1.00.xsd` (`TIBSCBSTot` / `gIBSUF`); `leiauteNFe_v4.00.xsd` elemento `IBSCBS` | Presente no XSD. Busca em `*.js` por `IBSCBS`, `cClassTrib`, `gIBSUF`, `vIBS` não encontrou uso. | Tratar o XSD como implementação e emitir grupo incompleto. |
| IBS municipal (`gIBSMun`, `vIBSMun`) | DECLARADA | Mesmos XSD, elemento `gIBSMun` | Idem. Sem coluna, cálculo ou XML operacional. | Misturar IBS UF e IBS município num único valor. |
| CBS federal (`gCBS`) | DECLARADA | Mesmos XSD, elemento `gCBS` | Idem. | Idem. |
| Imposto Seletivo (`IS`, `CSTIS`, `cClassTribIS`, `vIS`) | DECLARADA | `leiauteNFe_v4.00.xsd` elementos `IS` e `ISTot`; tipo `TIS` em `DFeTiposBasicos_v1.00.xsd` | Opcional (`minOccurs="0"`). Nenhum builder monta `<IS>`. | Confundir com ISSQN, que existe no leiaute e não é IS. |
| CST do IBS/CBS | DECLARADA | `TTribNFe` / elemento `CST` documentado como “Código Situação Tributária do IBS/CBS” | CST operacional do CDS é CSOSN/CST de ICMS, PIS, COFINS e IPI. | Reusar `csosn` / `cst` atuais como se fossem CST IBS/CBS. |
| cClassTrib | DECLARADA | `TcClassTrib` e elementos `cClassTrib` no XSD | Sem coluna em `produtos`, sem tabela de classificação, sem teste. | Classificar produto só por NCM. |
| Classificação tributária por produto | PARCIAL | `produtos.ncm`, `cfop`, `csosn`, `origem`, `cest`, `item_fiscal` em `backend/database.js` | Cadastro e importação gravam NCM/CSOSN/CFOP. Não há cClassTrib nem CST IBS/CBS. | NFC-e rejeita item sem NCM de 8 dígitos (`xmlBuilder.js`). Alterar cadastro sem regressão quebra emissão atual. |
| Alíquotas e reduções IBS/CBS/IS | AUSENTE | — | `aliquota_icms`, `aliquota_pis`, `aliquota_cofins` existem em `produtos`. Não há `aliquota_ibs*`, `aliquota_cbs`, `pRed` RTC. | As alíquotas atuais não alimentam o XML de venda. |
| Base de cálculo IBS/CBS/IS | AUSENTE | — | `vBC` do XML de saída NFC-e e NF-e venda é `0.00`. Não há `vBCIBSCBS` / `vBCIS` no código. | Ligar a base RTC ao `valor_fiscal` (que é parcela de estoque, não base de imposto). |
| Créditos tributários RTC | DECLARADA | XSD: `gEstornoCred`, `gCredPresOper`, `gCredPresIBSZFM`, `gTransfCred` | No código, crédito de ICMS SN é fixo: `pCredSN` e `vCredICMSSN` = `0.00` em `montarBlocoIcmsSimplesNacional`. | Copiar o crédito zerado do Simples para o crédito de IBS/CBS. |
| Devoluções e ajustes RTC | PARCIAL (legado) / AUSENTE (RTC) | `xmlBuilderNfeDevolucaoCompra.js`, `espelharTributosNfeDevolucaoCompra.js`, `resolverIcmsCrtEmitente.js`, `xmlBuilderNfeDevolucaoVenda.js` | Devolução espelha ICMS/PIS/COFINS/IPI da nota original e adapta ao CRT. Não há grupo IBS/CBS/IS nem `gAjusteCompet`. | Espelhar só ICMS numa devolução pós-2027 gera XML incompleto. |
| Segregação de valores IBS e CBS | AUSENTE | — | Não há campos separados de valor esperado, segregado ou recolhido. | Confundir com `valor_fiscal` / `valor_nao_fiscal`. |
| Regime tributário da empresa | PARCIAL | `configuracoes.fiscal_regime_tributario` → `configService.getFiscalConfig().crt` | CRT único da instalação (padrão `'1'`). NFC-e só emite grupo de Simples (`ICMSSN*`). NF-e de venda fixa `ICMSSN102`. Regime normal (CST ICMS00/20/…) só entra na devolução, via `resolverIcmsCrtEmitente.js`. | CRT 3 (regime normal) na NFC-e de venda não tem bloco ICMS correspondente no builder. |

### B.2 Motor fiscal atual (o que realmente calcula)

| Funcionalidade | Status | Arquivo / função | Evidência | Risco |
| --- | --- | --- | --- | --- |
| Cadastro do produto | IMPLEMENTADA | `backend/rotas/produtos.js`; UI `frontend/erp/js/produtos.js` | Persiste NCM, CFOP, CSOSN, origem, CEST, alíquotas ICMS/PIS/COFINS, `item_fiscal`. | Alíquota gravada não é a alíquota usada na nota. |
| Cadastro fiscal da empresa | IMPLEMENTADA | `backend/services/fiscal/configService.js`, chaves em `inserirConfiguracoesPadrao` | Ambiente, UF, série 55/65, CSC, CRT, IE, município, certificado. Empresa única na tabela `configuracoes`. | Não há tabela `empresas` fiscal. `empresa_id` em fechamento/TEF não é cadastro multiempresa de regime. |
| Regras tributárias de saída | PARCIAL | `xmlBuilder.js` `montarBlocoIcmsSimplesNacional`; `xmlBuilderNfeVenda.js` `buildNfeXml` | NFC-e: CSOSN 101/102/103/300/400/500/900; PIS CST 07 (`PISNT`); COFINS CST 07 (`COFINSNT`). NF-e venda: sempre `ICMSSN102` + PIS/COFINS CST 49 com alíquota e valor 0. | Qualquer inserção de IBS/CBS no mesmo `<imposto>` sem teste de ordem XSD quebra a nota atual. |
| Cálculo no PDV | PARCIAL | `frontend/pdv/js/pdv.js` `calcularDistribuicaoFiscalLocal`, `precalcularDistribuicaoFiscalVenda` | Calcula parcela fiscal × não fiscal do item (quantidade e valor). Fallback local se a API falhar. Não calcula ICMS, PIS, COFINS, IBS ou CBS. | Dois cálculos (PDV e backend) já existem para o valor fiscal líquido. Um terceiro no frontend para IBS seria duplicidade. |
| Cálculo no backend | PARCIAL | `backend/services/vendas/valorFiscalLiquido.js` `ratearAjusteComercialFxNF`; `backend/services/distribuidorEstoqueVenda.js` `distribuirQuantidadeVenda`; `backend/services/fiscal/modeloTotais.js` | Fonte oficial do valor fiscal líquido (desconto/acréscimo). `modeloTotais.js` fecha `vNF` comercial e zera `vPIS`/`vCOFINS`. | `valor_fiscal` persistido em `vendas_itens` é valor de mercadoria fiscal, não imposto. |
| Cálculo da NFC-e (mod. 65) | PARCIAL | `buildNfceXml` em `xmlBuilder.js`; emissão em `emissor.js` `emitirPorVendaId` | Monta XML 4.00, `vBC`/`vICMS`/`vPIS`/`vCOFINS` = 0.00. Valida identidade do `ICMSTot`. | Regressão de cStat por total inconsistente (já há proteção RC7.10.2.1 / RC7.10.4). |
| Cálculo da NF-e (mod. 55) venda | PARCIAL | `buildNfeXml` em `xmlBuilderNfeVenda.js`; `nfeEmissorVenda.js` | Mesmo padrão: CSOSN fixo, PIS/COFINS zerados, `validarIdentidadeICMSTot`. | Builder de venda é mais rígido que o de devolução (não usa `resolverIcmsCrtEmitente`). |
| Totais fiscais | IMPLEMENTADA (comerciais) | `modeloTotais.js` `determinarModeloDeTotais`, `calcularVNFSefaz`, `validarIdentidadeICMSTot` | MODELO_BRUTO × MODELO_LIQUIDO. Não há `vNFTot` (total com IBS/CBS/IS “por fora”). | Incluir IBS dentro de `vNF` atual altera a identidade já validada. |
| Persistência dos impostos da venda | AUSENTE | `vendas`, `vendas_itens` em `backend/database.js` | Item grava quantidade, preço, desconto, `item_fiscal`, `quantidade_fiscal`, `valor_fiscal`, `valor_nao_fiscal`. Não grava vICMS, vPIS, vIBS, vCBS, vIS. O XML fica em `nfce_notas.xml_enviado` / `nfe_notas.xml_enviado`. | Sem coluna, o monitor e o split não têm fato gerador consultável. |
| Impressão | PARCIAL | `danfe.js`, `DanfeTermicoRenderer.js`; chamado por `emissor.js` | O cupom recebe `tributos: xmlBase.valores`, que é `{ vProd, vDesc, vNF, vTroco, modelo }`. O renderer lê `tributos.vICMS`, `vPIS`, `vCOFINS` e, na ausência, imprime 0. Não há linhas IBS/CBS/IS. | Passar o objeto de totais comerciais como “tributos” mascara imposto zerado. |

**IBS/CBS podem ser calculados sem comprometer ICMS, PIS e COFINS?**  
Sim, **desde que o cálculo novo seja um módulo paralelo**, gravado em campos novos, e o XML atual continue a ser montado pelos builders existentes até uma sprint própria de emissão. Não há função única de “motor de impostos” para estender. Os pontos que não podem receber o cálculo no meio do fluxo são `buildNfceXml`, `buildNfeXml`, `modeloTotais.js` e o rateio F×NF.

**Duplicidade:** o pré-cálculo de valor fiscal líquido existe no backend (`valorFiscalLiquido.js`) e tem espelho no PDV (`aplicarDescontoProporcionalDistribuicao`). Isso é duplicidade comercial, não de imposto. Imposto de saída não é calculado no frontend.

### B.3 Documentos fiscais

| Funcionalidade | Status | Arquivo / função | Evidência | Risco |
| --- | --- | --- | --- | --- |
| NF-e modelo 55 — venda | IMPLEMENTADA (sem RTC) | `xmlBuilderNfeVenda.js`, `nfeEmissorVenda.js`, tabela `nfe_notas` | XML operacional sem `<IBSCBS>` / `<IS>`. `validarXsd: false` na emissão. | Ligar XSD obrigatório agora pode passar a exigir grupos que o builder não gera, ou rejeitar ordem. |
| NFC-e modelo 65 | IMPLEMENTADA (sem RTC) | `xmlBuilder.js` `buildNfceXml`, `emissor.js` | `mod` 65, versão `4.00`, imposto só ICMS SN + PISNT + COFINSNT. | Idem. |
| XML de emissão | PARCIAL | Builders acima | Geram e persistem `xml_enviado`. Grupos RTC ausentes. | — |
| XML de devolução | PARCIAL | `xmlBuilderNfeDevolucaoCompra.js` `montarImpostoItem`; `xmlBuilderNfeDevolucaoVenda.js`; `espelharTributosNfeDevolucaoCompra.js` | Espelha ICMS/PIS/COFINS/IPI/ST/FCP. Totais `vICMS`/`vPIS`/`vCOFINS` podem ser não zero na devolução. Sem RTC. | Devolução é o único fluxo que soma imposto de verdade. É o mais sensível a regressão. |
| Importação de XML | PARCIAL | `backend/shared/nfe/mappers/nfeXmlMapper.js` `mapearInfNFe` | Lê `ICMSTot`, itens, pag/cobr. Não lê `IBSCBSTot`, `ISTot`, `vNFTot`. | XML de fornecedor 2026/2027 perderá IBS/CBS na Central. |
| Parser de tributos | PARCIAL | `extrairTributosItemNfe.js` (operacional); `extrairTributosCompletosItemNfe.js` (devolução) | Operacional: CSOSN, CST, origem, CST PIS/COFINS/IPI. Completo: campos ICMS/PIS/COFINS/DIFAL. Nenhum campo RTC. | Dois parsers. Estender só o “completo” deixa a Central cega. |
| Central de Entradas | IMPLEMENTADA (sem RTC) | `central_entradas_*`, `CentralComprasBridgeService.js`, compras | Ponte compra + financeiro do XML (parcelas, IPI, ICMS-ST). Escrituração grava `csosn_cst`, `cst_pis`, `cst_cofins`, `cst_ipi` em `compras`. | Colunas de compra não comportam CST IBS/CBS nem cClassTrib. |
| Armazenamento e consulta | IMPLEMENTADA (documento) | `nfce_notas`, `nfe_notas`, `notas_recebidas`, `central_entradas_documentos` | XML integral armazenado. Consulta operacional não extrai IBS/CBS. | Dá para reler XML antigo depois; não dá para consultar imposto por SQL hoje. |
| Schemas XSD RTC | DECLARADA | `nfe_v4.00.xsd` inclui `leiauteNFe_v4.00.xsd`, que inclui `DFeTiposBasicos_v1.00.xsd` | Grupos opcionais. `prod_leiauteNFe_v4.00.xsd` **não** contém `IBSCBS` (leiaute paralelo usado como referência de ordem do ICMS em `resolverIcmsCrtEmitente.js`). | Dois leiautes convivem. Validar contra o arquivo errado dá falso positivo ou falso negativo. |
| Validação XSD no fluxo | PARCIAL | `validarXmlFiscal.js` `validarSchemaXsd` | Aponta para `nfe_v4.00.xsd` (o que inclui RTC). Emissão chama `validarXsd: false`. XSD roda em `pos_assinatura` se a função for chamada nessa fase. | Não foi executado nesta auditoria. Uso real em produção: **NÃO CONFIRMADO**. |

Não há biblioteca de sped/NF-e de terceiros em `package.json`. Dependências fiscais de runtime: `xml-crypto`, `xml2js`, `node-forge`. Pacote instalado não substitui implementação. Aqui nem há pacote de leiaute RTC além dos XSD do repositório.

### B.4 Banco de dados

Schema operacional: `backend/database.js`, carregado por `backend/server.js`. Existe cópia `database.js` na raiz do repositório; o servidor **não** a importa. Ela não é a fonte de runtime.

| Estrutura | Status | Onde | O que falta para IBS/CBS/IS |
| --- | --- | --- | --- |
| Tabelas fiscais | IMPLEMENTADA (legado) | `nfce_notas`, `nfe_notas`, `nfe_cce_eventos`, `nfe_operacional_logs`, `notas_recebidas`, `central_entradas_*`, `configuracoes` | Nenhuma coluna de imposto RTC. |
| Produtos | PARCIAL | `produtos` + `ALTER` de NCM, CFOP, CSOSN, origem, CEST, alíquotas ICMS/PIS/COFINS, `item_fiscal`, saldos fiscal/não fiscal | Criar (futuro): `cst_ibscbs`, `c_class_trib`, alíquotas e reduções IBS UF, IBS mun., CBS, CST IS, `c_class_trib_is`, alíquota IS. Não criar nesta etapa. |
| Empresas e regimes | PARCIAL | `configuracoes.fiscal_regime_tributario` (CRT 1/2/3/4 como string) | Não há regime IBS/CBS por empresa, nem alíquota de referência UF/município, nem vigência. Multiempresa fiscal: **NÃO CONFIRMADO** como cadastro; `empresa_id` aparece em fechamento e TEF sem tabela `empresas` de regime. |
| Impostos por item de venda | AUSENTE | `vendas_itens` | Criar (futuro) valores e bases por item: BC, IBS UF, IBS mun., CBS, IS, CST, cClassTrib usados no cálculo. |
| Totais da venda | AUSENTE (tributo) | `vendas.total`, `desconto`, `valor_recebido` | Criar (futuro) totais esperados de IBS UF, IBS mun., CBS, IS e `vNF` com impostos por fora, separados do `total` comercial. |
| Documentos fiscais | IMPLEMENTADA | `nfce_notas`, `nfe_notas` | XML cabe no TEXT atual. Falta índice/consulta estruturada dos grupos RTC. |
| Pagamentos | IMPLEMENTADA | `venda_pagamentos`, `venda_recebimentos` | Vínculo venda ↔ pagamento existe (forma, valor, TEF). Sem valor de imposto segregado. |
| Parcelas | IMPLEMENTADA | `contas_receber` (`numero_parcela`, `valor_parcela`, `valor_restante`, `status`) e `contas_receber_pagamentos` | Parcela financeira de crediário. Sem parcela de tributo. |
| Conciliação | PARCIAL | `tef_conciliacao`, `tef_conciliacoes`, `tef_fechamentos` | Concilia transação TEF × venda (NSU, valor, divergência). Não concilia imposto esperado × recolhido. Conciliação bancária de Split Payment: **AUSENTE**. |
| Fechamento fiscal | IMPLEMENTADA (outro domínio) | `backend/services/fechamento-fiscal/schema/fechamentoFiscalSchema.js` | Distribui recebimento em documento fiscal do dia. Não acumula IBS/CBS. |

### B.5 Split Payment

Cálculo de imposto e recolhimento efetivo são coisas diferentes. O CDS não calcula IBS/CBS e não recolhe imposto de forma segregada.

| Funcionalidade | Status | Evidência |
| --- | --- | --- |
| Identificação do IBS/CBS esperado por venda | AUSENTE | Sem cálculo e sem coluna. |
| Vínculo venda ↔ pagamento | IMPLEMENTADA | `venda_pagamentos.venda_id`, `venda_recebimentos.venda_id`, `VendaPagamentoService.js`. |
| Vínculo pagamento ↔ parcela | PARCIAL | Parcela nasce em `contas_receber` na venda a prazo (`VendaPagamentoService.js`). Pagamento de parcela em `contas_receber_pagamentos`. Não há FK de `venda_pagamentos` para `contas_receber`. |
| Identificação da liquidação financeira | PARCIAL | `contas_receber.status`, `data_pagamento`, `valor_restante`; recebimento TEF com NSU. Liquidação de tributo: ausente. |
| Valor efetivamente segregado | AUSENTE | Nenhuma coluna ou evento de segregação de IBS/CBS. |
| Valor efetivamente recolhido | AUSENTE | TEF grava valor da transação, não o tributo recolhido ao fisco. |
| Integração com adquirentes, bancos ou provedores | PARCIAL | TEF (Destaxa e fluxo próprio) em `backend/services/tef/`, `backend/rotas/tef.js`. Finalidade: pagamento. Não há API de split de IBS/CBS. |
| Conciliação imposto esperado × recolhido | AUSENTE | `tef_conciliacoes` concilia valor de cartão. |
| Histórico de eventos de split | AUSENTE | Há `tef_logs`, `nfe_operacional_logs`, `central_entradas_eventos`. Nenhum evento de split tributário. |
| Estorno, cancelamento e devolução | PARCIAL (venda/documento) | Cancelamento de venda e de NFC-e/NF-e implementado (`VendaFiscalService.js`, `cancelarNfce.js`, `cancelarNfe.js`). Não estorna recolhimento de IBS/CBS porque ele não existe. |

### B.6 Monitor fiscal RTC

| Indicador pedido | Status | Observação |
| --- | --- | --- |
| Valores calculados IBS/CBS/IS | AUSENTE | Não há cálculo. |
| Valores esperados | AUSENTE | — |
| Valores recolhidos | AUSENTE | — |
| Valores pendentes | AUSENTE | — |
| Divergências de tributo | AUSENTE | Divergência existente é de TEF ou de `ICMSTot`. |
| Histórico por venda e parcela | PARCIAL | Venda, NFC-e, NF-e, parcela e TEF são consultáveis. Tributo por parcela, não. |
| Acumulado diário / quinzenal / mensal / anual | AUSENTE para RTC | Relatórios de venda e fechamento fiscal do dia agregam documento e saldo, não IBS/CBS. |

**Estrutura reutilizável:** listagens de `nfce_notas` / `nfe_notas`, fechamento do dia e conciliação TEF servem de padrão de tela e de agregação por data. O módulo de monitor RTC precisa ser desenvolvido. Reusar a tela do fechamento fiscal do dia como se ela já fosse o monitor de IBS/CBS está incorreto: aquele módulo trata elegibilidade de saldo fiscal e transmissão de NFC-e (`FechamentoFiscalService.js`, `FechamentoFiscalElegibilidadeService.js`).

### B.7 Testes e regressão

Não há teste de IBS, CBS, IS, cClassTrib ou Split Payment. A suíte fiscal existente protege o comportamento atual e deve ser a rede de regressão **antes** de qualquer alteração de builder.

Testes úteis como regressão (não transmitem SEFAZ por desenho de teste unitário/local; confirmar o harness antes de rodar em lote):

| Área | Testes |
| --- | --- |
| Totais NFC-e / ICMSTot | `tests/fiscal/rc71021-icmstot-modelo-totais.test.js`, `tests/fiscal/rc7105-icmstot-multiplos-itens.test.js`, `tests/fiscal/rc7104-estabilizacao-nfce.test.js` |
| Valor fiscal líquido e pré-cálculo | `tests/vendas/rc7101-valor-fiscal-liquido.test.js`, `tests/vendas/microsprint2-precalculo-fiscal-ab.test.js`, `tests/vendas/fiscal-402-desconto-pagamento.test.js` |
| Diagnóstico de item | `tests/fiscal/diagnostico-itens-fiscais.test.js`, `tests/fiscal/aplicar-padrao-fiscal-produtos.test.js` |
| NFC-e XML / cupom | `tests/fiscal/nfce-xml-autorizado.test.js`, `tests/fiscal/nfce-cupom-unico.test.js`, `tests/fiscal/danfe-termico.test.js` |
| NF-e devolução (imposto espelhado) | `tests/faturamento/rc1-nfe-devolucao-compra.test.js`, `tests/faturamento/auditoria-fiscal-nfe-devolucao.test.js`, `tests/faturamento/previa-nfe-devolucao-compra.test.js`, `tests/faturamento/nfe-devolucao-itens-persistencia.test.js` |
| Parser / importação financeira | `tests/compras/rc541-importacao-financeira-nfe.test.js` |
| Pagamento / TEF sem adquirente real | `tests/tef/tef-fluxo-pagamento.test.js`, `tests/tef/tef-15-vinculo-venda.test.js`, `tests/tef/rc323-persistencia-tef.test.js`, `tests/fiscal/rc321-pix-grupo-pagamento-nfce.test.js` |
| Conciliação de caixa (não de tributo) | `tests/caixa/rc-fechamento-caixa-conciliacao.test.js` |
| Estoque fiscal × não fiscal | `tests/estoque/pdv-baixa-finalizacao-sqlite.test.js`, `tests/produtos/rc320-ajuste-estoque-fiscal-gerencial.test.js`, `tests/produtos/importacao-inicial-v2-estoque-fiscal.test.js` |
| Fechamento fiscal do dia | `tests/fiscal/fechamento-fiscal-dia-sprint01.test.js` e sprints seguintes em `tests/fiscal/` |

Não executar nesta fase, nem na primeira sprint: qualquer teste ou script que chame autorização, cancelamento ou consulta real na SEFAZ, e os runners em `docs/homologacao/tef/` que emitem documento. Exemplos de superfície sensível: `backend/services/fiscal/emissor.js`, `nfeEmissorVenda.js`, `tests/fiscal/fiscal-autorizacao-runtime.test.js`.

Multiempresa: há filtros `empresa_id` em relatório e fechamento (`RelatorioVendasService.js`). Não há suíte que prove regimes tributários distintos por empresa. Classificação: **NÃO CONFIRMADO** como requisito coberto por teste.

---

## C. Mapa de dependências

```text
configuracoes (CRT, série, CSC, município)
        │
        ▼
configService.getFiscalConfig
        │
        ├─► xmlBuilder.buildNfceXml ──────► emissor.emitirPorVendaId ──► nfce_notas
        │         ▲                              │
        │         │                              └─► danfe / cupom (tributos = totais comerciais)
        │         │
        ├─► xmlBuilderNfeVenda.buildNfeXml ─► nfeEmissorVenda ──► nfe_notas
        │
        └─► resolverIcmsCrtEmitente (somente devolução)
                  ▲
                  │
XML entrada ─► nfeXmlMapper / extrairTributos* ─► Central de Entradas ─► compras
                  │
                  └─► espelharTributos / xmlBuilderNfeDevolucao*

Produto (NCM, CSOSN, item_fiscal, saldos)
        │
        ▼
distribuidorEstoqueVenda + valorFiscalLiquido
        │
        ├─► PDV (pré-cálculo + fallback local)
        ├─► vendas / vendas_itens (valor_fiscal, não imposto)
        └─► itens enviados ao builder da NFC-e/NF-e

Venda ─► venda_pagamentos / venda_recebimentos ─► TEF / tef_conciliacoes
     └─► contas_receber (prazo) ─► contas_receber_pagamentos

Fechamento fiscal do dia ─► lê vendas, saldos e nfce_notas
                         └─► não lê imposto IBS/CBS (inexistente)
```

Dependência para a RTC, na ordem em que o código atual obriga:

1. Classificação no produto (CST IBS/CBS, cClassTrib, alíquotas) **antes** de qualquer cálculo.
2. Função pura de cálculo **antes** de persistir item e total.
3. Persistência do esperado por item e por venda **antes** de XML, split e monitor.
4. XML de saída e parser de entrada **depois** da persistência, para não haver imposto só dentro do XML.
5. Split Payment **depois** do valor esperado persistido e do vínculo de pagamento já existente.
6. Monitor **depois** de esperado e de recolhido. Sem os dois, a tela só mostraria zero.

O XSD já declara os grupos. Ele não desbloqueia os passos 1 a 3.

---

## D. Lista de bloqueadores

| Etapa futura | Bloqueio comprovado |
| --- | --- |
| Calcular IBS/CBS/IS | Não há cClassTrib, CST IBS/CBS, alíquota, redução nem base no cadastro. Não há função de cálculo. |
| Emitir grupo no XML | Builders de venda não montam `IBSCBS`/`IS`. NFC-e está presa ao bloco de Simples. NF-e de venda fixa `ICMSSN102`. Inserir grupo no meio de `buildNfceXml` / `buildNfeXml` sem regressão de `ICMSTot` é inseguro. |
| Ler XML de compra com RTC | `extrairTributosItemNfe` e `nfeXmlMapper` ignoram os grupos. |
| Persistir imposto da venda | `vendas_itens` e `vendas` não têm colunas. Gravar só no XML impede consulta, split e monitor. |
| Split Payment | Não existe valor esperado. Integração TEF não segrega tributo. Não há tabela de evento de recolhimento. |
| Monitor | Não existe fato (calculado, esperado, recolhido). Fechamento fiscal do dia não serve como fonte. |
| Regime | CRT único em `configuracoes`. NFC-e não emite CST de regime normal. IBS/CBS não depende do CRT do ICMS, mas o builder atual não tem ramificação para um segundo grupo. |
| Vigência e tabelas oficiais | Nenhuma tabela interna de alíquota de referência, cClassTrib ou vigência 2026/2027. **NÃO CONFIRMADO** qualquer carga externa. |
| Multiempresa | Sem cadastro de regime por empresa, uma alíquota global seria incorreta para mais de um emitente. Existência de mais de um emitente fiscal em produção: **NÃO CONFIRMADO**. |

---

## E. Proposta de ordem de implementação

Ordem técnica pelo que o código depende, não pelo calendário legal.

| Sprint | Objetivo | Por que nesta ordem |
| --- | --- | --- |
| RTC-01 | Contrato de cálculo puro + campos de classificação no produto, sem XML e sem SEFAZ | Não existe dado de entrada. Tudo o mais seria chute. |
| RTC-02 | Persistir resultado por item e total da venda em colunas novas, ao lado do `valor_fiscal` atual | XML e monitor precisam ler fato, não recalcular. |
| RTC-03 | Parser de entrada (`extrairTributos*` + DTO + Central) passa a ler `IBSCBS`/`IS` sem gravar em coluna de ICMS | Compra e devolução espelhada dependem do XML do fornecedor. |
| RTC-04 | Devolução passa a espelhar RTC quando o XML original tiver o grupo, sem mudar o espelho de ICMS | É o único fluxo que hoje soma imposto de verdade. |
| RTC-05 | NFC-e e NF-e de venda passam a incluir grupos opcionais, atrás de flag, com `ICMSTot` idêntico ao atual | Emissão é o maior risco de regressão e de transmissão. |
| RTC-06 | Split: valor esperado (RTC-02) × pagamento já vinculado × evento de segregação/recolhimento | Recolhimento sem esperado não concilia. |
| RTC-07 | Monitor: calculado, esperado, recolhido, pendente, divergência e acumulados | Só fecha quando RTC-02 e RTC-06 existem. |

Não começar por XML, nem por tela, nem por adquirente.

---

## F. Primeira sprint recomendada

**RTC-01 — Fundação de classificação e cálculo isolado.**  
Não iniciar até o Tech Lead aprovar este relatório.

**Objetivo:** dado um item com CST IBS/CBS, cClassTrib, bases e alíquotas explícitas, uma função pura devolve IBS UF, IBS município, CBS e IS, com teste. O XML, o PDV, a SEFAZ e o banco oficial permanecem iguais.

**Fora de escopo:** `buildNfceXml`, `buildNfeXml`, `emissor.js`, `nfeEmissorVenda.js`, migrations no banco oficial, transmissão, tela de monitor, TEF.

**Arquivos prováveis (ainda não criar):**

- `backend/services/fiscal/rtc/calcularTributosRtc.js` (função pura, sem `require` de banco ou de builder).
- `tests/fiscal/rtc/calcular-tributos-rtc.test.js`.
- Leitura apenas, na sprint seguinte de schema: `backend/database.js` (ALTER aditivo em `produtos`). Nesta primeira sprint, o teste pode passar o input em memória, sem ALTER.

**Critérios de aceite:**

1. A função separa IBS UF, IBS município e CBS. Não devolve um único “IBS”.
2. IS é independente de IBS/CBS.
3. Entrada sem cClassTrib ou sem alíquota falha de forma explícita. Não usa NCM nem CSOSN como substituto.
4. Nenhum teste novo importa `xmlBuilder.js` nem `emissor.js`.
5. Regressão verde, no mínimo: `rc71021-icmstot-modelo-totais`, `rc7105-icmstot-multiplos-itens`, `rc7101-valor-fiscal-liquido`.
6. Diff não altera `vendas_itens`, builders de XML nem `configuracoes` de cliente.

**Testes necessários na sprint:** casos de alíquota zero, redução de base, arredondamento em centavos, soma IBS UF + IBS mun. = IBS total, e um caso em que o total comercial (`vNF`) permanece igual ao de hoje quando o caller ignora o resultado RTC.

---

## G. Riscos de regressão

Pontos que não podem mudar sem o teste citado.

| Ponto | Por que quebra | Teste mínimo antes de mexer |
| --- | --- | --- |
| `modeloTotais.js` e `validarIdentidadeICMSTot` | SEFAZ rejeita `vNF` diferente da identidade vProd − vDesc + frete + ST + IPI | `rc71021`, `rc7105`, `rc7104` |
| `buildNfceXml` / bloco CSOSN + PIS 07 + COFINS 07 | NFC-e de Simples em produção | `nfce-cupom-unico`, `diagnostico-itens-fiscais`, `rc321-pix-grupo-pagamento-nfce` |
| `buildNfeXml` (ICMSSN102 fixo) | NF-e de venda não usa o resolver de CRT | testes de faturamento de NF-e venda que montam XML local |
| `resolverIcmsCrtEmitente.js` e espelho de devolução | Único cálculo real de ICMS/PIS/COFINS; ordem dos campos segue XSD | `auditoria-fiscal-nfe-devolucao`, `rc1-nfe-devolucao-compra` |
| `valorFiscalLiquido.js` e fallback do PDV | Dois algoritmos precisam permanecer iguais; não são imposto | `rc7101`, `microsprint2-precalculo-fiscal-ab` |
| `distribuidorEstoqueVenda.js` e saldos `saldo_fiscal` / `saldo_nao_fiscal` | “Fiscal” aqui é estoque documentado, não tributo novo | `pdv-baixa-finalizacao-sqlite`, `rc320-ajuste-estoque-fiscal-gerencial` |
| `extrairTributosItemNfe` / Central | Compra deixa de preencher CSOSN/CST se o parser mudar de forma destrutiva | `rc541-importacao-financeira-nfe` e testes `central-nfe-*` |
| `venda_pagamentos` + TEF | Split não pode reescrever NSU, valor ou status | `tef-15-vinculo-venda`, `rc323-persistencia-tef` |
| `validarSchemaXsd` apontando para `nfe_v4.00.xsd` | O leiaute já tem grupos RTC opcionais; ligar validação sem grupo completo, ou contra `prod_leiauteNFe_v4.00.xsd`, muda o resultado | Não habilitar `validarXsd: true` na emissão nesta fase |
| Cupom `tributos: xmlBase.valores` | Objeto não tem `vICMS`; a impressão mostra zero | `danfe-termico` |

---

## H. Evidências

### H.1 RTC declarado só no XSD

- `backend/schemas/nfe_v4.00/nfe_v4.00.xsd` inclui `leiauteNFe_v4.00.xsd`.
- `leiauteNFe_v4.00.xsd` inclui `DFeTiposBasicos_v1.00.xsd`.
- `leiauteNFe_v4.00.xsd` por volta das linhas 5080–5088: elementos opcionais `IS` (`TIS`) e `IBSCBS` (`TTribNFe`).
- Mesmo arquivo, por volta das linhas 5516–5528: `ISTot`, `IBSCBSTot`, `vNFTot` (“Valor Total da NF considerando os impostos por fora IBS, CBS e IS”).
- `DFeTiposBasicos_v1.00.xsd`: `TTribNFe` (CST IBS/CBS, `cClassTrib`, `gIBSCBS`, créditos e ajustes), `TIS` (`CSTIS`, `cClassTribIS`), `TIBSCBSTot` com `gIBSUF`, `gIBSMun`, `vIBS`, `gCBS`.
- `prod_leiauteNFe_v4.00.xsd`: contém ISSQN; **não** contém `IBSCBS` (busca sem ocorrência).

### H.2 Código operacional sem RTC

Busca em `*.js` por identificadores `IBSCBS`, `cClassTrib`, `gIBSUF`, `vIBS`, `aliquota_ibs`, `aliquota_cbs`: nenhuma ocorrência.

XML de NFC-e (`backend/services/fiscal/xmlBuilder.js`, `buildNfceXml`):

- `montarBlocoIcmsSimplesNacional`: CSOSN; em 101, crédito `0.00`; em 900, `pICMS` e `vICMS` `0.00`.
- PIS `PISNT` CST `07`; COFINS `COFINSNT` CST `07`.
- `ICMSTot`: `vBC`, `vICMS`, `vPIS`, `vCOFINS` fixos em `0.00`.
- `verProc` `CDGESTAO-NFCE-1.0.0`, `versao="4.00"`.

XML de NF-e venda (`xmlBuilderNfeVenda.js`): `ICMSSN102` com CSOSN do item (padrão `102`); PIS e COFINS `49` com base, alíquota e valor `0.00`.

Emissão (`emissor.js`): `buildNfceXml` → `validarXmlFiscal({ validarXsd: false })` → cupom com `tributos: xmlBase.valores`.

### H.3 Alíquotas de produto não usadas na saída

Colunas em `backend/database.js`: `aliquota_icms`, `aliquota_pis`, `aliquota_cofins`.  
Gravação: `backend/rotas/produtos.js` e `backend/services/importacao-inicial-produtos/importer.js`.  
Uso em serviço fiscal: apenas fallback de `pICMS` na devolução de compra (`xmlBuilderNfeDevolucaoCompra.js`). Não há leitura dessas alíquotas em `xmlBuilder.js` nem em `xmlBuilderNfeVenda.js`.

### H.4 “Fiscal” do PDV não é tributo

- `frontend/pdv/js/pdv.js`: `calcularDistribuicaoFiscalLocal` reparte quantidade e valor entre saldo fiscal e não fiscal.
- `backend/services/vendas/valorFiscalLiquido.js`: rateio de desconto/acréscimo sobre esse valor.
- `vendas_itens`: `valor_fiscal`, `valor_nao_fiscal`, `quantidade_fiscal`, `quantidade_nao_fiscal`.
- `backend/services/mpfc/MotorPoliticaFiscalComercial.js`: política comercial; o próprio arquivo declara que não calcula e não gera XML.

### H.5 Regime

- Padrão `fiscal_regime_tributario` = `'1'` em `inserirConfiguracoesPadrao` (`backend/database.js`).
- `configService.js` expõe `crt`.
- `resolverIcmsCrtEmitente.js`: Simples quando CRT é 1 ou 4; usado pela devolução e por `validarXmlFiscal` no modelo 55. Não é usado por `buildNfceXml` nem por `buildNfeXml`.

### H.6 Parser

- Operacional: `backend/shared/nfe/mappers/extrairTributosItemNfe.js`, consumido por `nfeXmlMapper.js`.
- Completo (ICMS/PIS/COFINS/DIFAL, sem RTC): `extrairTributosCompletosItemNfe.js`, consumido por `espelharTributosNfeDevolucaoCompra.js`.

### H.7 Pagamento sem recolhimento de imposto

- `venda_pagamentos` e `venda_recebimentos` em `backend/database.js`.
- Parcelas: `contas_receber`, `contas_receber_pagamentos`.
- TEF: `tef_transacoes`, `tef_conciliacao`, `tef_conciliacoes`.
- Serviço: `backend/services/vendas/VendaPagamentoService.js`.

### H.8 Dependências

`package.json`: sem biblioteca de NF-e/SPED. XML via `xml2js` e `xml-crypto`.

---

## Confirmação de não alteração

Nesta auditoria não houve:

- alteração de código de produção;
- migration ou escrita no banco oficial;
- transmissão de NF-e, NFC-e ou evento à SEFAZ;
- alteração de configuração fiscal de cliente;
- execução de testes que emitem documento.

O único arquivo criado é este relatório.
