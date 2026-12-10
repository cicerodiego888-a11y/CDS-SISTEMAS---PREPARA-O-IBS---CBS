# TEF-HML-KEY-02 — Isolamento do boot e preparação do precheck criptográfico

**Tipo:** auditoria + desenho de precheck (**sem execução** do precheck / sem Electron operacional)  
**Data:** 2026-12-09  
**Chave vigente (KEY-01):** fingerprint `abfd6c4be7598aa8` · store SHA `f7565c7f…`  
**Chave histórica:** `1c6d56245ac4e501` — quarentena; fora de escopo de recuperação aqui  
**Homologação Destaxa:** **não** aprovada  

---

## 1. Mapa do fluxo de inicialização (Electron oficial)

Entrada típica: `electron-erp.js` / `electron-pdv.js` → `electron-common.js` (`CDS_APP_MODULO=erp|pdv`).

```
[load electron-common]
  1. sincronizarGateFinanceiroDoUsuario()     ← lê User env; pode setar DESTAXA_REAL_TRANSACTION_ENABLED
  2. delete TEF_ENCRYPTION_KEY
  3. configurarPerfilTef(app)                 ← define/valida userData + Local State (safeStorage context)
  4. DB_DIR := ProgramData\MercantilFiscal\dados
  5. app.whenReady → iniciarBackendLocal
       5a. selecionar porta HTTP
       5b. exigirChaveCriptograficaTef
            → provisionarChaveTef({ safeStorage, dbDir })
                 • lê .tef-signing-key.v1
                 • safeStorage.decryptString(ciphertext)
                 • valida via obterChavePublica() (evidence)
                 • process.env.TEF_ENCRYPTION_KEY = segredo
       5c. require('./backend/server')        ← HTTP + rotas (inclui /tef)
       5d. createWindow(PDV/ERP)
       5e. agendarInitClientErpOficialSeAutorizado()
            → só se CDS_TEF_ERP_INIT_CLIENT_ONCE=1
```

### Cadeia criptográfica (trecho desejável do precheck)

| # | Etapa | Módulo |
|---|---|---|
| 1 | Electron + `app.setPath('userData')` | perfil `cds-sistemas-erp` |
| 2 | `safeStorage.isEncryptionAvailable()` | OSCrypt/DPAPI do perfil |
| 3 | Ler `.tef-signing-key.v1` | `tefSigningKeyProvisioner` |
| 4 | `decryptString` | safeStorage |
| 5 | `TEF_ENCRYPTION_KEY` | env do **processo** |
| 6 | `cryptoService` | sob demanda (AES) |
| 7 | `obterChavePublica()` | `tefReconciliationEvidence` (Ed25519) |
| 8 | Demais TEF | **fora** do precheck isolado |

---

## 2. Efeitos colaterais possíveis do boot completo (`npm start`)

| Efeito | Quando | Risco operacional |
|---|---|---|
| Propagar gate User→Process | **Sempre** no load de `electron-common` | Se User=1, gate liga no processo mesmo sem setx local |
| Abrir SQLite oficial `mercadao.db` | Ao carregar `backend/server` / database | Leitura/migrations de schema em boot |
| HTTP backend + rotas TEF | Após chave OK | Superfície de API (permits/pagar sob chamada) |
| `require('TefManager')` → singleton | Ao carregar código que importa TefManager | Construtor: `obterClienteCompartilhado()` + `setImmediate(garantirRecuperacao)` |
| Recuperação TEF automática | `garantirRecuperacao` no início | Pode tocar pendências/payloads; **não** é TX pinpad, mas é efeito TEF |
| NativeHost spawn | Só em `cliente.iniciar()` / load bridge | **Não** no construtor; ainda assim cliente fica preparado |
| INIT_CLIENT Destaxa | `CDS_TEF_ERP_INIT_CLIENT_ONCE=1` | Host + Client reais |
| Soft-fail FIRST_INSTALL | store ausente | ERP sobe **sem** TEF |
| Fail-closed decrypt | store presente + DPAPI falha | Aborta startup (dialog) |
| Rede/cliente remoto, impressoras IPC | paralelo ao boot | Não financeiro TEF, mas processo “vivo” |

**Conclusão:** `npm start` / Electron ERP-PDV completo **não** é caminho isolado para precheck. Gate OFF **não** basta: recuperação TEF e backend sobem independentemente do gate.

---

## 3. Componentes — o que pode iniciar automaticamente

| Componente | No boot oficial? | No precheck isolado proposto? |
|---|---|---|
| DestaxaNativeHost (spawn) | Não automático; possível se algo chamar `iniciar` / INIT_CLIENT env | **Proibido** |
| V$Pague Client | Não no trecho chave; INIT_CLIENT pode | **Proibido** |
| DLL Destaxa | Via Host/INIT | **Proibido** |
| TEF Manager operacional | Sim, se rotas/módulos importarem singleton | **Proibido** (`require` bloqueado) |
| Gates | Sync User→Process no boot | Precheck: forçar leitura sem sync de gate (ou gate=0 explícito na sprint futura) |
| Permits / leases / sessões TEF-28 | Só sob API/chamada | **Proibido** |
| Transações / EST / PIX | Só sob fluxo pagar | **Proibido** |
| Rotinas de recuperação | `garantirRecuperacao` se TefManager carregar | **Proibido** (não importar TefManager) |

---

## 4. Caminho seguro para precheck (existe)

**Sim.** O mecanismo oficial `lerChaveTefPersistida({ safeStorage, dbDir })` + `obterChavePublica()` **não** depende de NativeHost, DLL, TefManager ou `backend/server`.

Precedente de código (já usado em homologação, fora do ERP completo):

- `KEY-RECOVERY-04/gerar-chave-nova.js` — Electron mínimo + safeStorage  
- Trecho inicial de `DESTAXA-TESTES-11/diag-bootstrap-e-host.js` — decrypt + fingerprint **antes** de Host (Host veio depois e deve ser **omitido**)

Harness proposto (não executado nesta sprint):

`docs/homologacao/tef/TEF-HML-KEY-02/precheck-cripto-isolado.js`

- Hard-stop sem `TEF_HML_KEY_02_EXECUTE=1`
- Allowlist: `electron` + `tefSigningKeyProvisioner` + `tefReconciliationEvidence`
- Denylist: TefManager, DestaxaNativeHost*, `backend/server`, koffi
- Compara fingerprint com `abfd6c4be7598aa8` e SHA do store com prefixo `f7565c7f`
- Assinatura/validação de claims sintéticos **só em memória**
- Não regrava store; não exporta segredo

### Pré-condições (sprint futura de execução)

1. Autorização PO para **apenas** precheck cripto.  
2. `userData` = `cds-sistemas-erp` (mesmo da KEY-RECOVERY-04).  
3. Store ativo intacto (`f7565c7f…`).  
4. Env: `TEF_HML_KEY_02_EXECUTE=1`; **sem** `CDS_TEF_ERP_INIT_CLIENT_ONCE`; gate preferencialmente `0`.  
5. Não rodar `npm start` em paralelo no mesmo perfil se houver risco de lock/concorrência.

### Se o isolamento fosse insuficiente

Seria necessário (proposta **sem** implementar agora):

- Flag de boot `CDS_TEF_CRYPTO_PRECHECK_ONLY` em `electron-common` que para **após** provisionar chave e **antes** de `require(server)` / TefManager — **não** é bypass de segurança; é early-exit documentado.  
- Ou manter harness Electron mínimo separado (preferido; já desenhado).

---

## 5. Procedimento técnico proposto (não executado)

1. Conferir SHA do store (read-only) = `f7565c7f…`.  
2. Lançar Electron **só** com `precheck-cripto-isolado.js` + `TEF_HML_KEY_02_EXECUTE=1`.  
3. `app.setPath('userData', …\cds-sistemas-erp)`.  
4. `safeStorage` disponível.  
5. `lerChaveTefPersistida({ safeStorage, dbDir: …\dados })`.  
6. Fingerprint `sha256(keyBytes).slice(0,16)` == `abfd6c4be7598aa8`.  
7. `obterChavePublica()` retorna SPKI.  
8. Assinar/validar payload sintético em memória (ou registrar se o contrato de claims exigir factory oficial — fingerprint já prova identidade).  
9. `delete TEF_ENCRYPTION_KEY`; `app.exit`.  
10. Gravar JSON de evidência em `docs/homologacao/tef/TEF-HML-KEY-02/` (sprint futura).

---

## 6. Testes estáticos executados

```
node --test --test-concurrency=1 tests/tef/tef-hml-key-02-boot-isolamento.test.js
```

Cobertura: ordem do boot; provisioner sem NativeHost; evidence só env; TefManager auto-recovery; NativeHost spawn sob demanda; harness com hard-stop e denylist.

| Suíte | Resultado |
|---|---|
| `tests/tef/tef-hml-key-02-boot-isolamento.test.js` | **7/7 pass** |
| Execução do harness `precheck-cripto-isolado.js` | **Não executada** (bloqueada por desenho / restrição da sprint) |

---

## 7. Confirmações

| Restrição | Cumprida |
|---|---|
| Não iniciar Electron / `npm start` | Sim |
| Não descriptografar/regravar stores | Sim |
| Não alterar `TEF_ENCRYPTION_KEY` / chaves | Sim |
| Não NativeHost / DLL / Client / permits / TX | Sim |
| Não banco / commit / push | Sim |
| Worktree preservada | Sim |

**Fim TEF-HML-KEY-02 — caminho isolado demonstrado por análise estática + harness proposto bloqueado; precheck não executado.**
