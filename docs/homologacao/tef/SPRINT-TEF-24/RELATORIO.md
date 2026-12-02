# TEF-24 — Homologação do contrato oficial EST Destaxa

**Data:** 2026-12-01  
**Modo:** documental + validação tipada com mocks (sem EST real, sem CRT, sem alteração de TEF-14/venda 86)  
**Restrições cumpridas:** `estornoComercialHabilitadoNoCds` permanece `false`; sem commit; sem banco oficial; sem NFC-e.

---

## Resumo

O portal público Destaxa **não** publica payload EST. No pacote local **1.83**, exemplos/RTF descrevem EST com `transacao_data` + `transacao_nsu` + `transacao_valor`, mas a tabela normativa `docs/06` não lista esses campos e o formato da data **diverge**.  

CDS documentou o contrato **provisório**, tipou DTO/validação estrita e critérios de habilitação futura. **EST continua desabilitada.** Solicitação técnica pronta em `SOLICITACAO-TECNICA-DESTAXA-EST.md`.

---

## Bloco A — Contrato oficial

### Fonte e versão

| Fonte | Versão / URL | Payload EST? |
|-------|----------------|--------------|
| Pacote Destaxa local (DLL/docs/exemplos/RTF) | **1.83** | Parcial (exemplos + RTF §§4–5) |
| `docs/06` tabela de operações | 1.83 | Nome `EST` = “Estorno de transação” |
| `docs/06` tabela normativa de **entrada** | 1.83 | **Não lista** data/NSU/valor |
| `docs/09` códigos `resultado` | 1.83 | Tabela **geral** (não exclusiva EST) |
| Portal | https://destaxa.com.br/documentacao-destaxa/ | **Não** publica campos EST |
| Confirmação escrita Destaxa/ACB (D-02/D-03) | — | **Ausente** |

**Status homologação CDS:** `AGUARDANDO_CONFIRMACAO_ESCRITA_DESTAXA`

### Payload provisório documentado (sem segredos)

Entrada DLL observada nos exemplos (fluxo rápido):

```text
operacao = EST
entrada:
  transacao_data  = <data da tx original>   # formatos observados: yyyy-MM-dd | dd/MM/yy | dd/MM/yyyy
  transacao_nsu   = <NSU original>
  transacao_valor = <valor com ponto e 2 casas>  # ex.: 1.00
```

Alternativa (RTF §5): inicia sem campos → coleta `99` de data/NSU/valor → confirmação `Sim` → `00` → `finaliza(0)`.

Campos **não** observados como entrada EST nos exemplos: `transacao_autorizacao`, terminal/loja (pertencem a `iniciaClientDestaxa`).

### Identificadores

| Identificador | Nos exemplos EST | No CDS |
|---------------|------------------|--------|
| NSU (`transacao_nsu`) | Entrada / coleta | Obrigatório no DTO |
| Autorização | **Não** na entrada EST | Trilha CDS; TEF-17 ainda usa em diagnóstico |
| Id transação CDS | N/A | `tef_transacao_id` / `venda_id` |
| Terminal/estabelecimento | Client, não EST | Contexto `iniciaClient` |
| Valor | Entrada / coleta | Obrigatório; parcial **não** documentado |
| Data/hora | Entrada / coleta | Obrigatório; formato **não** homologado |

### Matriz de códigos de retorno (semântica CDS)

Base: tabela geral `docs/09` — **não há tabela exclusiva EST**.

| Código | Semântica CDS proposta | Confirma estorno? |
|--------|------------------------|-------------------|
| `00` + `finaliza(0)` | `ESTORNO_CONFIRMADO` | **Sim** (somente após finaliza) |
| `00` sem finaliza | `ESTORNO_SOLICITADO` | Não |
| `99` | coleta/confirmação pendente | Não |
| `03`/`04`/`09` | recusado/abortado | Não |
| `05`/`FF` | dados inválidos | Não |
| `08`/`F1`/`FE` | timeout / desconhecido | Não — retry financeiro proibido |
| (sinal CDS) já realizado | `ESTORNO_JA_REALIZADO` | Idempotente; sem nova tentativa |
| (sinal CDS) não localizada | `TRANSACAO_ORIGINAL_NAO_LOCALIZADA` | Não |

### Síncrono / recuperação

Fluxo observado: **síncrono com coleta** (`inicia` → `continua` → `00` → `finaliza(0)`).  
**Não** há API dedicada de consulta/recuperação EST no pacote 1.83. Timeout permanece UNKNOWN + reconciliação CDS (sem inventar EST).

### Janela / parcial / idempotência

**Não confirmados** no material oficial local → CDS **não assume**.

---

## Bloco B — Auditoria de implementação

### Mapeamento CDS ↔ Destaxa

| Artefato CDS | Situação vs contrato |
|--------------|----------------------|
| `OPERACOES.EST` | Alinhado (constante) |
| `CONTRATO_CANCELAMENTO_DESTAXA` | Mantém execução **off**; agora referencia campos **provisórios** TEF-24 |
| `destaxaEstContrato.js` | **Novo** — DTO, validação, matriz, estados, critérios |
| `DestaxaRealAdapter.cancelarPagamento` | Continua seguro (sem DLL EST) |
| Proteção TEF-23 | Intacta: TEF aprovada bloqueia cancelamento comercial sem estorno confirmado |

### Lacunas / incompatibilidades

1. `camposEntradaEstDocumentados` permanece `null` (só exemplos → `camposEntradaEstProvisoriosExemplos`).
2. Formato `transacao_data` triplo sem escolha oficial (D-02).
3. CDS exige autorização para tentativa futura; exemplos EST não a enviam (H-EST-05).
4. Sem matriz exclusiva EST; sem janela/parcial/idempotência oficiais.
5. Portal web sem payload → dependência de resposta escrita.

### DTO / validação estrita

`validarEstPedido` / `criarEstPedidoDto` em `destaxaEstContrato.js`:

- exige NSU + data + valor;
- valida formatos de data **observados** (com aviso `FORMATO_NAO_HOMOLOGADO`);
- detecta NSU/autorização/valor incompatíveis com TEF original;
- `execucaoPermitida` **sempre false** nesta sprint.

### Estados persistentes

`NAO_SOLICITADO` · `ESTORNO_SOLICITADO` · `ESTORNO_CONFIRMADO` · `ESTORNO_RECUSADO` · `ESTORNO_DESCONHECIDO_OU_TIMEOUT` · `ESTORNO_JA_REALIZADO` · `TRANSACAO_ORIGINAL_NAO_LOCALIZADA`

### Vínculo EST ↔ TEF/venda

`montarVinculoEstornoConfirmado`: preserva `tef_transacao_id_original`, `venda_id`, NSU/autorização/valor originais, NSU de estorno e comprovantes; só `financialState=CANCELLED` com confirmação explícita.

### Critérios para habilitar no futuro (H-EST-01..06)

Todos **pendentes**. Só após confirmação escrita Destaxa + testes mock + decisão PO: `estornoComercialHabilitadoNoCds=true`.

---

## Bloco C — Testes

```text
node tests/tef/tef-24-contrato-oficial-est.test.js   → 13 ok
node tests/tef/tef-23-integridade-cancelamento-tef-aprovada.test.js → 9 ok
node tests/tef/tef-21-reconciliacao-inexistent.test.js → 8 ok
```

| Cenário | Resultado |
|---------|-----------|
| Payload válido provisório (sem execução) | OK |
| Campo obrigatório ausente | OK |
| NSU/autorização incompatíveis | OK |
| Valor divergente | OK |
| EST confirmado (mock) + vínculo | OK |
| EST recusado | OK |
| Timeout/UNKNOWN | OK |
| Duplicata / já realizado | OK |
| Regressão TEF-23 | OK |
| Regressão TEF-21 | OK |

---

## Arquivos

| Arquivo | Papel |
|---------|--------|
| `backend/services/tef/destaxa/destaxaEstContrato.js` | Contrato provisório + DTO + validação + estados |
| `backend/services/tef/destaxa/destaxaCancelamentoPolitica.js` | Referência TEF-24; EST **ainda off** |
| `tests/tef/tef-24-contrato-oficial-est.test.js` | Testes mock |
| `docs/homologacao/tef/SPRINT-TEF-24/SOLICITACAO-TECNICA-DESTAXA-EST.md` | Pedido formal |
| `docs/homologacao/tef/SPRINT-TEF-24/RELATORIO.md` | Este relatório |

**Não alterados:** TEF-14, venda 86, recebimentos, banco oficial, flag de habilitação EST.

---

## Bloqueios restantes (objetivos)

1. Resposta escrita Destaxa/ACB a D-02 (formato data) e D-03 (entrada/coleta/retornos).  
2. Exemplo oficial completo EST (cartão; PIX se aplicável).  
3. Decisão se autorização entra na DLL.  
4. Definição oficial de janela / parcial / idempotência (ou “não aplicável”).  
5. Manter `estornoComercialHabilitadoNoCds=false` até H-EST-01..06.  
6. Enviar `SOLICITACAO-TECNICA-DESTAXA-EST.md` (CNPJ preenchido pelo PO).

---

## Conclusão

| Dimensão | Avaliação |
|----------|-----------|
| Fonte oficial completa do payload EST | **Não disponível** (provisório 1.83 + portal sem detalhe) |
| Documentação CDS do contrato provisório | **Feita** |
| Validação tipada / testes mock | **Feitos** |
| Execução EST no CDS | **Desabilitada** |
| TEF-14 / venda 86 | **Inalteradas** |
| Homologação EST | **Não declarar** |

**Veredito TEF-24:**  
**CONTRATO EST PROVISÓRIO DOCUMENTADO · EXECUÇÃO PERMANECE BLOQUEADA · AGUARDAR CONFIRMAÇÃO ESCRITA DESTAXA/ACB · NÃO HABILITAR EST**
