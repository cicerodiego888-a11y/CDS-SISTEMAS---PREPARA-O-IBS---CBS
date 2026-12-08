# DESTAXA-PIX-04 — Revalidação de sessão TEF-28

**Data:** 2026-12-08  
**Modo:** somente leitura (sem renovar sessão, sem permit, sem Host/DLL/cobrança, sem testes que escrevem no ledger)  
**Ledger:** `%LOCALAPPDATA%\CDS-SISTEMAS\tef\destaxa-homologacao-tef28.json`

---

## Veredito

| Campo | Valor |
| --- | --- |
| Sessão | **`EXPIRADA`** (`TTL_SESSAO`) — id `sessao_1ad8df9c2b2cf3e68f830995` |
| Permit PIX ISSUED | **Não** — `TEF27-PIX` PAGAMENTO está **BLOQUEADO** |
| Consumo pelo teste PIX-03 | **Não** — nenhum `consumidoEm` novo; crédito PAGAMENTO já era CONSUMED desde 00:32Z |
| Causa do efeito colateral | `autorizarPagamento` → `encontrarPermitPagamentoIssuidoTef28` aplicou TTL já vencido e **gravou** o ledger |
| Pré-check PIX seguro agora? | **Não**, sem nova sessão TEF-28 + permit PIX ISSUED (ação PO futura; **não** feita aqui) |

---

## 1. Estado atual da sessão

| Campo | Valor |
| --- | --- |
| `status` | **EXPIRADA** |
| `id` | `sessao_1ad8df9c2b2cf3e68f830995` |
| `ativadoEm` | `2026-12-08T00:30:51.874Z` |
| `expiraEm` / TTL | `2026-12-08T08:30:51.874Z` (TTL 8h) |
| `encerradoEm` | `2026-12-08T12:38:41.455Z` |
| `motivoEncerramento` | `TTL_SESSAO` |
| `atualizadoEm` (arquivo) | `2026-12-08T12:38:41.457Z` (= horário do teste PIX-03) |

A sessão **já estava com TTL vencido** desde ~08:30Z. Continuava marcada `ATIVA` no disco até o teste disparar o sweep de expiração.

---

## 2. Situação dos permits (incl. os 5 revogados)

`sessao.expirada` registrou **`permitsRevogados: 5`**. Só permits em status **ISSUED** são convertidos para **BLOQUEADO** (`revogarPermitsRestantesNaSessao`).

| Slot | Fase | permitId | Status agora | Observação |
| --- | --- | --- | --- | --- |
| `TEF27-DEBITO` | PAGAMENTO | `permit_1fbb7f1aa39ccdf43a43c5cf` | **BLOQUEADO** | Conta nos 5 (era ISSUED) |
| `TEF27-DEBITO` | EST | `permit_d0cf63d93e889a895c7ba02c` | **BLOQUEADO** | Conta nos 5 |
| `TEF27-CREDITO` | PAGAMENTO | `permit_b91bd1ab7b0d488b76c5a5aa` | **CONSUMED** | Já consumido `2026-12-08T00:32:26Z` — **não** entra nos 5 |
| `TEF27-CREDITO` | EST | `permit_275a315426e628e8b4af4e5a` | **BLOQUEADO** | Conta nos 5 |
| `TEF27-PIX` | PAGAMENTO | `permit_e2c9044a117ee7778d9a816d` | **BLOQUEADO** | Conta nos 5; `consumidoEm` = null |
| `TEF27-PIX` | DEVOLUCAO_PIX | `permit_f4179b99b217345d7232affe` | **BLOQUEADO** | Conta nos 5; `consumidoEm` = null |

**Confirmação:** o teste **não consumiu** permit. Apenas a expiração por TTL bloqueou os ISSUED restantes.

---

## 3. Slot `TEF27-PIX`

| Campo | Valor |
| --- | --- |
| `estado` | `AGUARDANDO_VINCULO` |
| `vendaId` | `null` |
| PAGAMENTO | **BLOQUEADO** (operação `PIX`) — **sem ISSUED** |
| DEVOLUCAO_PIX | **BLOQUEADO** |

Não há permit PIX utilizável para pré-check/cobrança.

---

## 4. Pendência / identidade financeira inconclusiva

| Fonte | Resultado |
| --- | --- |
| `tef_transacoes` status `pendente` (DB RO `mercadao.db`) | **Lista vazia** |
| Linhas `tipo` contendo pix (amostra) | **Nenhuma** neste DB |
| NativeHost `blockedIdentities` | **Não inspecionado** (Host não iniciado, conforme restrição) |

Nenhuma pendência TEF em tabela no caminho RO usado pelas sprints Destaxa. Runtime do Host permanece desconhecido até pré-check autorizado.

---

## 5. Causa do efeito colateral (teste PIX-03)

**Não** foi o mero `require` / construção do `DestaxaRealAdapter`.

Cadeia observada:

1. Teste `gate real permanece OFF e PIX sem permit bloqueia antes da DLL` chama `adapter.autorizarPagamento({ tipo: 'pix_tef', ... })`.
2. `prepararAutorizacao` chama `encontrarPermitPagamentoIssuidoTef28` **sem** `configurarCaminhoLedgerParaTeste` → usa o ledger **operacional**.
3. Essa função faz `marcarExpiracaoSeNecessario(ledger)` e, se o TTL já passou, **`gravarLedgerUnlocked`** + audita `sessao.expirada`.
4. No instante do teste (12:38Z), `expiraEmMs` (08:30Z) já era ≤ agora → gravou EXPIRADA e bloqueou 5 ISSUED.

Trecho relevante: `destaxaHomologacaoTef28Ativacao.js` (`encontrarPermitPagamentoIssuidoTef28` + `marcarExpiracaoSeNecessario`); adapter em `DestaxaRealAdapter.prepararAutorizacao`.

**Classificação:** side-effect de **sweep de TTL com escrita** em caminho de “busca de permit”, não de consumo financeiro. Correção (ex.: snapshot RO nos testes / não gravar TTL em lookup) tocariam módulo **compartilhado** TEF-28 → **não corrigir nesta sprint** sem autorização.

---

## 6. Condição necessária para pré-check seguro do 1º PIX

1. **Não** rodar testes/unitários que chamem `autorizarPagamento` / `inspecionarSessaoTef28` / `encontrarPermitPagamentoIssuidoTef28` contra o ledger operacional sem override de caminho.  
2. PO autorizar **nova** sessão TEF-28 (a atual está EXPIRADA).  
3. Emitir permit PAGAMENTO **ISSUED** no slot `TEF27-PIX` (venda nova R$ 1,00), sem reutilizar CRT.  
4. Pré-check Host/PinPad/Client com gate OFF; D-06/contrato conforme PIX-02/03.  
5. Só então 1× cobrança PIX controlada.

**Esta sprint não renovou sessão nem emitiu permit.**

---

## Artefatos

- `RELATORIO.md` (este)  
- `EVIDENCIA-LEDGER-TEF28-RO.json`  
- `EVIDENCIA-TEF-PENDENTES-RO.json`  
- `_ro-tef-pendentes.js` (consulta SQLite readonly; não altera DB)
