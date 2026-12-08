# CG-FISCAL-01 — Habilitação do CSC e armazenamento seguro

**Projeto:** CDS Gráfica / CDS Sistemas  
**Data:** 2026-12-07  
**Escopo:** NFC-e CSC (homologação + produção)  
**Emissão SEFAZ / NFC-e real nesta sprint:** **não**

---

## 1. Auditoria (pré-implementação)

### 1.1 Fluxo existente

| Camada | Achado |
| --- | --- |
| UI | Campos CSC em `frontend/erp/js/fiscal.js` (Plataforma Fiscal / Centro), visíveis só com SUPER_ADMIN + implantação `ERP_FISCAL`/`ERP_MULTICAIXA` |
| API | `GET/PUT /api/fiscal/config` — tokens e senha em **texto claro** na resposta |
| Persistência | Tabela `configuracoes` (chave/valor): `fiscal_id_csc`, `fiscal_token_csc` (+ homologação sem seed) |
| Uso | `configService.getFiscalConfig` → QR (`qrcode.js`) / emissão |
| Crypto | `cryptoService` AES-CBC (TEF) + `safeStorage` Electron — **não** usados no CSC |

### 1.2 Por que o cadastro “parecia desabilitado”

1. CSC só no Centro → **SUPER_ADMIN**.  
2. Com `ERP_SEM_FISCAL`, o formulário fiscal some.  
3. Não havia painel dedicado com status/ações; tokens plaintext no formulário geral.

### 1.3 Lacunas corrigidas nesta sprint

- Token em claro no banco e no `GET /fiscal/config`  
- Sem status operacional (cadastrado/validado/erro)  
- Sem endpoints dedicados de cadastro/substituição/validação  
- Homologação sem seed e com fallback cruzado de token documentado como risco  
- `console.log` do mapa fiscal completo (removido)

---

## 2. Implementação

### 2.1 Criptografia autenticada

- Módulo: `backend/services/fiscal/cscCrypto.js`  
- Algoritmo: **AES-256-GCM** (IV 12 + auth tag)  
- Prefixo: `cscgcm1:`  
- Chave: exclusivamente `TEF_ENCRYPTION_KEY` (servidor / Electron `safeStorage`)  
- Sem chave fixa no código; chave ausente/inválida → **gravação recusada** (`503` / código `FISCAL_CSC_CRYPTO_KEY_*`)

### 2.2 Serviço de negócio

- `backend/services/fiscal/cscService.js`  
- Ambientes **independentes**: `producao` × `homologacao`  
- Operações: status, cadastrar, substituir, validar (local: decrypt + formato; **sem** SEFAZ)  
- Bloqueio de **token cruzado** entre ambientes  
- Metadados: `fiscal_csc_meta_producao` / `fiscal_csc_meta_homologacao` (status, data, responsável)

### 2.3 API (`backend/rotas/fiscal.js`)

| Método | Rota | Função |
| --- | --- | --- |
| GET | `/api/fiscal/csc/status` | Situação sem segredos |
| PUT | `/api/fiscal/csc/:ambiente` | Cadastrar (`substituir=false`) / substituir |
| POST | `/api/fiscal/csc/:ambiente/validar` | Validar configuração |
| GET | `/api/fiscal/config` | **Redigido** (sem token/senha) |
| PUT | `/api/fiscal/config` | **Rejeita** chaves CSC (obriga endpoint dedicado) |

Cadastro/substituição/validação: **SUPER_ADMIN**.

### 2.4 UI (`frontend/erp/js/fiscal.js`)

Painel CSC com botões habilitados:

- Cadastrar CSC  
- Substituir CSC  
- Consultar situação  
- Validar configuração  

Estados exibidos: não cadastrado / cadastrado / pendente de validação / validado / com erro.  
Token **nunca** reexibido após gravar (`type=password`, limpo no success).

### 2.5 Persistência / migration

- Sem novas tabelas (reuso `configuracoes`).  
- Seeds `INSERT OR IGNORE` em `backend/database.js` e `database.js`.  
- SQL incremental: `docs/homologacao/fiscal/CG-FISCAL-01/migracao-csc-keys.sql`  
- Legado plaintext: lido até a primeira **Validar**/**Substituir**, que regrava em GCM.  
- Rollback seguro: remover apenas chaves meta/homolog vazias (documentado no SQL).

### 2.6 Isolamento entre empresas

Instalação **single-tenant** (`configuracoes` global da base do cliente). Não há tabela multi-empresa fiscal; o isolamento é por banco/cliente. Tokens não saem no browser; PUT genérico não aceita CSC.

---

## 3. Arquivos alterados / criados

| Arquivo | Ação |
| --- | --- |
| `backend/services/fiscal/cscCrypto.js` | **Novo** |
| `backend/services/fiscal/cscService.js` | **Novo** |
| `backend/services/fiscal/configService.js` | Decrypt interno + redaction + remoção de log sensível |
| `backend/rotas/fiscal.js` | Endpoints CSC + bloqueio PUT genérico + GET redigido |
| `backend/database.js` / `database.js` | Seeds CSC homolog + meta |
| `frontend/erp/js/fiscal.js` | Painel CSC + ações |
| `tests/fiscal/cg-fiscal-01-csc-seguro.test.js` | **Novo** (8 testes) |
| `docs/homologacao/fiscal/CG-FISCAL-01/migracao-csc-keys.sql` | Migration incremental |
| Este relatório | Entrega |

---

## 4. Testes

```
node --test tests/fiscal/cg-fiscal-01-csc-seguro.test.js
→ 8 pass / 0 fail
```

Cobertura dos itens obrigatórios:

| # | Critério | Evidência |
| ---: | --- | --- |
| 1 | Cadastro homologação | teste isolamento |
| 2 | Cadastro produção | idem |
| 3 | Isolamento ambientes | tokens distintos + bloqueio cruzado |
| 4 | Persistência pós “reinício” | re-leitura do store + cipher estável |
| 5 | Substituição | cipher muda; plaintext novo |
| 6 | Token vazio | `FISCAL_CSC_TOKEN_VAZIO` |
| 7 | Chave ausente | `FISCAL_CSC_CRYPTO_KEY_UNAVAILABLE` |
| 8 | Sem exposição na API | redaction |
| 9 | Isolamento empresas | single-tenant + sem vazamento HTTP |
| 10 | Regressão fiscal QR | `fiscal-qrcode.test.js` **9 ok** |

---

## 5. Critérios de aprovação

| Critério | Status |
| --- | --- |
| Homologação e produção independentes | **Atendido** |
| Tokens criptografados em repouso (GCM) | **Atendido** |
| Consulta de status sem segredos | **Atendido** |
| Substituição | **Atendido** |
| Testes obrigatórios | **Atendido** (8/8 + QR) |
| UI reflete estado do backend | **Atendido** (painel + `/csc/status`) |

---

## 6. Pendências / observações

1. **Certificado senha** continua plaintext no banco (fora do escopo CSC; redigida no GET).  
2. Validação CSC é **local** (cripto + formato) — conforme restrição de não transmitir à SEFAZ.  
3. UI CSC permanece no Centro (SUPER_ADMIN + ERP fiscal); não é atalho visual sem backend.  
4. Ambientes Electron sem `TEF_ENCRYPTION_KEY` **não** gravam CSC (erro explícito) — correto.  
5. Worktree TEF/RTC pré-existente **não** foi revertido.

**Sprint CG-FISCAL-01 concluída tecnicamente.** Emissão NFC-e real / SEFAZ permanece fora de escopo.
