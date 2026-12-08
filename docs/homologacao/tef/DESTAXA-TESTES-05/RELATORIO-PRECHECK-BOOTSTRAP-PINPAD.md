# DESTAXA-TESTES-05 — Pré-check de bootstrap e PinPad

**Data:** 2026-12-07  
**Tipo:** diagnóstico READ-ONLY (pós DESTAXA-TESTES-04)  
**Banco:** oficial `C:\ProgramData\MercantilFiscal\dados\mercadao.db` (`OPEN_READONLY` / `DatabaseSync readOnly`)  
**Host / DLL / TX / permits / slots / leases:** **não iniciados, não emitidos**  
**Código / config / cadastro / banco:** **não alterados** nesta sprint

Objetivo: verificar se a remoção administrativa da identidade TEF 20 permite um bootstrap seguro no eixo `blockedIdentities`, e identificar a configuração correta do PinPad.

---

## 1. Classificações

| Eixo | Classificação | Motivo em uma linha |
| --- | --- | --- |
| **Bootstrap (gate identidades)** | **APTO** | Zero `pendente`; diagnóstico `blockedIdentities=[]` → `securityState=VALIDATED` |
| **Bootstrap (ciclo Host vivo)** | **NÃO VERIFICÁVEL** | Host **ausente**; proibido iniciar nesta sprint |
| **Bootstrap (síntese PO)** | **APTO*** | *Gate que bloqueava `TX_START` por id=20 está limpo; prova de `HOST_READY`+claims ao vivo fica para sprint autorizada |
| **PinPad** | **BLOQUEADO** | CDS `porta_com=COM4`; runtime ativo só **COM5** (OK); comunicação não testada |
| **Débito** | **BLOQUEADA** | Host ausente + PinPad desalinhado + ledger TEF-28 ausente |
| **Crédito** | **BLOQUEADA** | Sem permit/ledger verificável + mesmos bloqueios Host/PinPad |
| **PIX** | **BLOQUEADA** | D-06 + allowlist só `CRT` + permit PIX não verificável + Host ausente |

\*Para autorização de **iniciar Host** (sem TX), o eixo identidades está **APTO**. Para autorizar **cobrança**, ver modalidades (**BLOQUEADAS**).

---

## 2. Segurança TEF

### 2.1 Pendências e `blockedIdentities`

Fonte: `EVIDENCIA-TEF-RO.json` (query espelho de `listarTransacoesPendentes` / critério de bootstrap).

| Item | Resultado |
| --- | --- |
| `status='pendente'` | **[]** (0 linhas) |
| `blockedIdentities` (diagnóstico) | **[]** |
| `securityState` diagnóstico | **`VALIDATED`** |
| TEF 20 | `nao_realizada` / smoke1 (pós TESTES-04) |
| Candidatas inconclusivas (`pendente`/`processando`/… ou `aprovado` sem venda) | **[]** |

Distribuição atual `tef_transacoes`:

| status | n |
| --- | ---: |
| aprovado | 9 |
| negado | 6 |
| nao_realizada | 4 |
| erro | 1 (id=**19**, pix_tef, venda 105) |
| pendente | **0** |

**id=19 `erro`:** não entra em `listarTransacoesPendentes`; **não** integra o mapa clássico de `blockedIdentities`. Histórico TEF-60 / lease MRT06 — fora do gate de pendentes; sem evidência nova de identidade financeira aberta.

### 2.2 Reconciliação / descriptografia / chave

| Item | Resultado | Nota |
| --- | --- | --- |
| Último log TEF relevante | id **292** `RECONCILIACAO_ADMINISTRATIVA_INEXISTENTE` (TEF 20) | TESTES-04 |
| Tipos de log reconciliatórios | presentes (LIBERADA/COMMIT/RESULTADO_TARDIO/ADMIN…) | histórico; sem erro novo pós-04 |
| Store `.tef-signing-key.v1` | **existe** (191 B, `algoritmo=electron-safeStorage`, `versao=1`, ciphertextLen=128, mtime 2026-11-06) | metadados only |
| `TEF_ENCRYPTION_KEY` neste processo diagnóstico | **ausente** | esperado fora do Electron |
| Derivação `obterChavePublica()` aqui | falha `TEF_RECONCILIACAO_SEGREDO_AUSENTE_OU_INVALIDO` | sem env/safeStorage |
| Descriptografia de `payload_retorno` neste processo | **NÃO VERIFICÁVEL** | exige chave provisionada via Electron `safeStorage` |
| Risco residual bootstrap | Histórico 05/12: kill **`bootstrap de segurança falhou`** após `HOST_READY` — compatível com falha de claims/chave/descriptografia; **não retestado** | |

Conclusão chave: **formato do store OK**; **validade operacional da chave = NÃO VERIFICÁVEL** sem subir o CDS/Electron (proibido aqui).

### 2.3 Outras identidades inconclusivas

Nenhuma linha `pendente`. Nenhuma `aprovado` órfã (`venda_id IS NULL`). Único `erro` = id 19 (terminal operacional de falha PIX, não fila de bootstrap clássica).

---

## 3. Native Host (sem iniciar)

| Item | Estado |
| --- | --- |
| Processo Native Host agora | **AUSENTE** |
| CDS / Electron | **AUSENTE** |
| Client V$Pague | **UP** — `VSPagueClient.exe` PID **5676**, desde 2026-12-07 09:59:59 |
| `.conf` Destaxa | **PRESENTE** — `C:\VBI\V$Pague\Client\V$PagueClient_Destaxa_LojaACB_TACB0139.conf` (88 754 B, mtime 2026-12-07 10:00:04) |
| Ledger TEF-28 em disco | **AUSENTE** — `%LOCALAPPDATA%\CDS-SISTEMAS\tef\destaxa-homologacao-tef28.json` |
| Último motivo de falha Host (jsonl) | 2026-12-05: **`bootstrap de segurança falhou`** → `CRASHED` após `HOST_READY` |
| Últimas ops nativas | 2026-12-07 01:55Z / 01:58Z — `TX_START` → `HOST_SECURITY_OPERATION_BLOCKED` (contexto **pré** TESTES-04, com id=20 `pendente`) |
| Observability mtime | 2026-12-06 22:58:22 (sem evento novo nesta sprint) |

Dependências de inicialização (inspecionadas, não exercitadas): Client UP + `.conf` presente + store de chave presente + banco sem pendentes. **Não** há prova de Host READY pós-TESTES-04.

`OPERACOES_REAIS_PERMITIDAS = ['CRT']` permanece (`destaxaConstantes.js`).

---

## 4. PinPad

### 4.1 Cadastro CDS (readonly)

| Campo | Valor |
| --- | --- |
| id | 1 |
| fabricante / modelo | Gertec / **PPC930** |
| codigo | `GERTEC_PPC930` |
| **`porta_com`** | **`COM4`** |
| habilitado / ativo | 1 / 1 |
| status CDS | `desconhecido` |
| `configuracoes.tef_ativo` | `"false"` |

### 4.2 Runtime Windows (hoje)

| Porta | Instância USB `VID_1753&PID_C902` | Em `SERIALCOMM` | `Win32_SerialPort` | Interpretação |
| --- | --- | --- | --- | --- |
| **COM5** | `…&3` ConfigFlags=0 | **Sim** (`USBSER000`) | **OK** — PPC-920/930 CDC | **Instância ativa** |
| **COM4** | `…&4` ConfigFlags=0 | **Não** | Ausente | Residual / ghost com `PortName=COM4` |
| **COM3** | `…&2` ConfigFlags=**32** | **Não** | Ausente | Nó órfão / não operacional |

`mode` lista apenas **COM5** (além de CON).  
`Get-PnpDevice` **não** foi usado nesta coleta (comandos PnP penduraram no ambiente); enumeração via registro + `Win32_SerialPort` + `SERIALCOMM`.

### 4.3 Correlação

| Camada | Estado |
| --- | --- |
| VID/PID | Gertec **1753:C902** (PPC-920/930 CDC) — alinhado ao modelo CDS |
| Instância ativa | **COM5** |
| Cadastro CDS | **COM4** |
| `.conf` Destaxa | sem literal `COMn` (TESTES-02) — **não** resolve a porta |
| Comunicação com dispositivo | **não** realizada (proibido) |

**Configuração correta sugerida (diagnóstico, sem aplicar):** alinhar `tef_pinpads.porta_com` → **COM5** *ou* estabilizar USB para a instância histórica COM4 voltar a ser a única OK — decisão explícita do PO; **não** alterado nesta sprint.

---

## 5. Modalidades

### 5.1 Débito — **BLOQUEADA**

1. Native Host / CDS **não** em execução.  
2. PinPad CDS **COM4** vs ativo **COM5**.  
3. Ledger TEF-28 **ausente** (permit débito não revalidável).  
4. Sem autorização PO para TX.  
5. Allowlist `CRT` favorável **não** basta sem Host+porta corretos.

### 5.2 Crédito — **BLOQUEADA**

1. Mesmos bloqueios Host/PinPad/ledger.  
2. Sem evidência de permit crédito ISSUED atual.  
3. Histórico de NSU crédito no repositório permanece frágil (TESTES-01).

### 5.3 PIX — **BLOQUEADA**

1. D-06 / pendências formais Destaxa (carregadas de TESTES-01).  
2. `OPERACOES_REAIS_PERMITIDAS=['CRT']` — PIX exige permit TEF-28 tipado.  
3. Ledger ausente; permit PIX não verificável.  
4. Host ausente; id=19 `erro` histórico sem NSU.

---

## 6. O que mudou desde TESTES-02 / TESTES-04

| Antes (TESTES-02) | Agora (TESTES-05) |
| --- | --- |
| id=20 `pendente` → `blockedIdentities` → bloqueio estrutural de `TX_START` | id=20 **`nao_realizada`**; pendentes **[]**; mapa bloqueado **vazio** |
| Bootstrap “seguro” impossível com id=20 | Gate de identidades **APTO**; ciclo Host vivo ainda **NÃO VERIFICÁVEL** |
| PinPad COM4 cadastro / COM5 OK | **Inalterado** — divergência permanece |

---

## 7. Próximos passos (NÃO executar sem PO)

1. Autorizar **subir CDS/Electron** e observar um bootstrap Host (sem TX): claims `VALIDATED`, mapa vazio, ausência de kill por “bootstrap de segurança falhou”.  
2. No mesmo ciclo, confirmar provisionamento da chave (`safeStorage` → `TEF_ENCRYPTION_KEY`) e descriptografia de payloads na fila (hoje vazia).  
3. Autorizar alinhamento PinPad (`porta_com=COM5` **ou** recuperação COM4) — escrita de cadastro **fora** desta sprint.  
4. Só então reavaliar débito/crédito/PIX com ledger/permits e autorização financeira explícita.

**Não** emitir permits, **não** liberar slots/leases, **não** executar CRT/PIX nesta continuidade sem nova ordem do PO.

---

## 8. Evidências

| Arquivo | Conteúdo |
| --- | --- |
| `EVIDENCIA-TEF-RO.json` | Pendências, status, pinpads, logs, chave (metadados) |
| `EVIDENCIA-HOST-PINPAD-RO.json` | Processos, COM/USB, conf, key store, ledger, obs |
| `coletar-evidencias-ro.js` | Coletor RO reutilizável (não altera produto) |
| Este relatório | Síntese para o PO |

Referências: DESTAXA-TESTES-01…04; `%LOCALAPPDATA%\CDS-SISTEMAS\logs\destaxa-nativehost-observability.jsonl`; `tefRepository.consultarPendentes`; `TefManager._criarBootstrapSeguranca`.

---

## 9. Critérios de aceite desta sprint

| Critério | Status |
| --- | --- |
| Pendências / blockedIdentities pós-TEF20 | **Atendido** — vazios |
| Host inspecionado sem iniciar | **Atendido** |
| PinPad COM4/COM5 + VID/PID + vs `porta_com` | **Atendido** |
| Classificações Bootstrap / PinPad / modalidades | **Atendido** (§1) |
| Sem escrita / sem TX / worktree de produto preservado | **Atendido** |

**Parar após o diagnóstico. Aguardando autorização do PO.**
