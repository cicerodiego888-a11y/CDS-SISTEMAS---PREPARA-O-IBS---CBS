# DESTAXA-ENV-RESTORE-01 — Restauração controlada do ambiente de homologação

**Data:** 2026-12-07  
**Estado:** **PARADA OBRIGATÓRIA — aguardando autorização explícita do PO**  
**Ativação executada?** **Não**

Par inseparável candidato (não misturar com `dados`):

| Arquivo | Path | SHA-256 |
| --- | --- | --- |
| Banco | `...\dados-bc stire novo\mercadao.db` | `decd94101e6e1bb0af39a6e037f8cfc0a38623bfe234f3d4d1439d1b6082ddcb` |
| Store TEF | `...\dados-bc stire novo\.tef-signing-key.v1` | `875ecf8addf7a0addcca778a7fadc157a275d8f81c66b68805a2dced95459167` |

---

## 1. Pré-validação

### 1.1 Processos

| Processo | Estado |
| --- | --- |
| Electron / `electron-erp` / `electron-pdv` | **Encerrado** (nenhum encontrado) |
| `npm start` CDS | **Encerrado** |
| Cursor helper `node` | Presente (IDE — não abre `mercadao.db` de produção) |
| `VSPagueClient.exe` | **UP** (PID 5676) — Client Destaxa; **não** é ERP/PDV |

**Gate ERP/PDV:** OK para planejar. Antes da ativação efetiva, manter ERP/PDV fechados; Client V$Pague pode permanecer (não grava o par TEF CDS).

### 1.2 WAL / SHM

| Diretório | `mercadao.db-wal` | `mercadao.db-shm` | Nota |
| --- | --- | --- | --- |
| Candidato BC | **4 124 152 B** (mtime 15:55Z) | 32 768 B | WAL **não vazio** — exige atenção antes de qualquer rename |
| Oficial `dados` | 0 B | 32 768 B | Auxiliares de abertura readonly recente; WAL vazio |

### 1.3 Integridade estrutural (readonly)

| Banco | `PRAGMA integrity_check` | TEF count | PinPad |
| --- | --- | ---: | --- |
| Candidato BC | **ok** | 20 | COM5 |
| Oficial `dados` | **ok** | 1 | COM4 |

### 1.4 Hashes e caminho íntegro

| Check | Resultado |
| --- | --- |
| Diretório candidato existe | **Sim** |
| Store SHA = `875ecf8a…` | **OK** |
| DB SHA = `decd9410…` | **OK** |
| Formato store `electron-safeStorage` v1 | **OK** |
| Pares oficial ≠ candidato | **OK** (não misturados) |

Evidência: `EVIDENCIA-PRECHECK-RO.json`.

---

## 2. Como o CDS define `DB_DIR`

| Camada | Comportamento |
| --- | --- |
| `electron-common.js` | `process.env.DB_DIR = process.env.DB_DIR \|\| %PROGRAMDATA%\MercantilFiscal\dados` |
| `backend/database.js` | `resolverDirBanco()` via `diagnostics/databasePath.js`; abre `path.join(DB_DIR,'mercadao.db')` |
| `configuracaoService.js` | `getDbDir()` → mesmo default; `config/` e `configuracoes.json` sob `DB_DIR` |
| `tefSigningKeyProvisioner` | Lê/grava `.tef-signing-key.v1` em `dbDir` (= `DB_DIR`) |
| `backend/backup.js` | Backup relativo a `DB_DIR` |

**Conclusão:** um único env `DB_DIR` governa banco + store TEF + `config/`. Apontar `DB_DIR` para o candidato ativa o **par inteiro** sem copiar arquivos.

### Consumidores relevantes do diretório de dados

- Backend SQLite (`mercadao.db`)
- Provisioner TEF (`.tef-signing-key.v1`)
- Config persistente (`config/configuracoes.json`, `config-servidor.json`)
- Fiscal / CSC / backups sob o mesmo root
- Scripts de homologação que hardcodam `...\MercantilFiscal\dados`

---

## 3. Plano de ativação (ainda **não** executado)

### Estratégia recomendada (reversível, sem misturar arquivos)

**Opção A — Preferencial: só `DB_DIR` de sessão**

1. ERP/PDV encerrados; confirmar nenhum Electron.  
2. (Opcional, pós-autorização) checkpoint WAL do candidato com ferramenta oficial SQLite **somente se** PO autorizar e CDS estiver down — objetivo: WAL→main sem perder bytes; **não** apagar store.  
3. Iniciar CDS com:

```text
DB_DIR=C:\ProgramData\MercantilFiscal\dados-bc stire novo
```

(ex.: variável de ambiente de usuário/sessão ou launcher homologação — **sem** alterar o default permanente até PO confirmar).  
4. Validar readonly: `tefCount=20`, PinPad COM5, store path sob o novo `DB_DIR`.  
5. **Não** iniciar Native Host / permits / cobrança nesta etapa (chave ainda órfã no OSCrypt `User`).

**Reversão A:** encerrar CDS; remover/overridar `DB_DIR`; próxima subida volta a `%PROGRAMDATA%\MercantilFiscal\dados`. Ambos os diretórios intactos.

### Opção B — Alternativa (mais invasiva): swap de diretórios

Só se PO exigir path canônico `...\dados` sem env:

1. CDS down; checkpoint WAL candidato.  
2. Renomear `dados` → `dados-pos-troca-YYYYMMDD` (preserva par atual).  
3. Renomear `dados-bc stire novo` → `dados` (**par inteiro**).  
4. Reversão: inverter os dois renames.

**Proibido:** copiar só `mercadao.db` ou só `.tef-signing-key.v1` entre pastas.

---

## 4. Apresentação ao PO (parada obrigatória)

### Caminhos

| Papel | Caminho |
| --- | --- |
| **Atual (oficial default)** | `C:\ProgramData\MercantilFiscal\dados` |
| **Candidato homologação** | `C:\ProgramData\MercantilFiscal\dados-bc stire novo` |

### Arquivos que seriam afetados

| Escopo | Opção A (`DB_DIR`) | Opção B (rename) |
| --- | --- | --- |
| Conteúdo dos pares | **Nenhum** arquivo movido | Renomeia **diretórios inteiros** |
| Config lida pelo CDS | Passa a ler `config/` do candidato | Idem após rename |
| Store/banco bytes | Inalterados | Inalterados (só path) |
| Worktree git | Inalterado | Inalterado |

### Estratégia de reversão

- **A:** unset `DB_DIR` + restart.  
- **B:** reverter os dois renames com CDS parado.

### Impacto ERP / PDV / Electron

| Componente | Impacto na ativação |
| --- | --- |
| ERP/PDV | Passam a ver banco de 20 TEFs / COM5 / store `875ecf8a…` |
| Electron `userData` | **Não** muda (`cds-sistemas-erp` FIRST_INSTALL); decrypt do store histórico **continua** dependente de KEY-RECOVERY |
| Native Host | Continua bloqueado até rewrap/chave — **não** iniciar nesta sprint |
| V$Pague Client | Independente do `DB_DIR` CDS |

### Preservação dos dois pares

| Par | Conteúdo | Após Opção A | Após Opção B |
| --- | --- | --- | --- |
| Homologação | DB `decd9410…` + store `875ecf8a…` | Intactos no BC; lidos via `DB_DIR` | Intactos sob nome `dados` |
| Atual “PC antigo” | DB `40d99145…` + store `ceb5fe40…` | Intactos em `dados` | Intactos sob `dados-pos-troca-*` |

---

## 5. Riscos registrados (pré-ativação)

1. **WAL não vazio no candidato** — ativação por rename sem checkpoint pode perder commits em voo; Opção A com CDS closed mitiga; checkpoint só com autorização.  
2. **Chave TEF ainda órfã no perfil `User`** — restaurar `DB_DIR` **não** resolve decrypt; Host `VALIDATED` permanece bloqueado até KEY-RECOVERY.  
3. Scripts/docs que hardcodam `...\dados` podem divergir do env até atualização documental.

---

## 6. Restrições respeitadas

- Troca **não** executada.  
- Sem sobrescrever banco/store; sem decrypt; sem chave nova.  
- Sem Native Host / permits / finance.  
- Recovery 01C intocado; sem banco temporário.  
- Worktree preservado; sem commit/push/reset.

---

## 7. Decisão solicitada ao PO

Autorizar **uma** das opções:

1. **A)** Ativar homologação só com `DB_DIR=...\dados-bc stire novo` (recomendado).  
2. **B)** Swap de diretórios para path canônico `dados`.  
3. **Abortar** — manter default atual.

Resposta necessária por escrito antes de qualquer alteração de configuração ou filesystem.

**Fim DESTAXA-ENV-RESTORE-01 — pré-validação OK; ativação suspensa.**
