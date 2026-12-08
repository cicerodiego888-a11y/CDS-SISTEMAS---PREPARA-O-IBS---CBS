# DESTAXA-TESTES-02 — Diagnóstico Host security + PinPad COM4/COM5

**Data:** 2026-12-07  
**Tipo:** diagnóstico READ-ONLY  
**Parecer:** causas **identificadas** para o bloqueio de `TX_START` e para a divergência de porta PinPad  
**Proibições respeitadas:** sem iniciar Host/DLL/Client; sem COM/PinPad; sem TX; sem permits; sem cobrança/cancelamento; sem alteração de código/config/banco; sem banco temporário; worktree preservado (apenas este relatório).

Leitura oficial do SQLite foi **somente `OPEN_READONLY`** (consulta), sem escrita.

---

## 1. Veredito

| Tema | Conclusão |
| --- | --- |
| `HOST_SECURITY_OPERATION_BLOCKED` em `TX_START` | **Causa específica sustentada:** identidade financeira **`transactionId=20`** (`tef_transacoes.status='pendente'`, `tipo=pix_tef`) entra em `blockedIdentities` via `listarTransacoesPendentes` → Host recusa **qualquer** `TX_START` enquanto o mapa bloqueado não estiver vazio |
| Bootstrap “falhou” (05/12) | **Causa de runtime distinta** (kill após `HOST_READY`); mensagem fina do provider **não** ficou no observability — falta evidência do motivo textual exato daquele crash |
| PinPad porta efetiva | **CDS configurado em COM4**; **Windows hoje só reporta COM5=OK** (COM4/COM3=`Unknown`). `.conf` Destaxa **não** grava literais `COMn` |
| Config vs runtime | Divergência **clara** entre cadastro CDS (`porta_com=COM4`) e enumeração PnP atual (ativo em **COM5**) |

---

## 2. Native Host — `HOST_SECURITY_OPERATION_BLOCKED`

### 2.1 Mecanismo no código (duas mensagens, mesmo código de erro)

Em `DestaxaNativeHost._autorizarOperacaoTransacional`:

1. **Se `blockedIdentities.size > 0` e operação = `TX_START`:**  
   `HOST_SECURITY_OPERATION_BLOCKED` — *“TX_START recusado: há identidades financeiras inconclusivas recuperadas”*.
2. **Senão, se permit one-shot ausente/divergente/já consumido:**  
   mesmo código — *“autorização de operação ausente, divergente ou já consumida”*.

O log de observabilidade **só grava o código**, não a mensagem. Portanto o ramo exato de cada evento histórico não está no jsonl; a **causa estrutural atual** do ramo (1) está comprovada pelos dados.

### 2.2 Identidade que impede novo `TX_START` agora

Consulta readonly `mercadao.db`:

| Campo | Valor |
| --- | --- |
| `tef_transacoes.id` | **20** |
| `status` | **`pendente`** |
| `tipo` | **`pix_tef`** |
| `venda_id` | `null` |
| `nsu` / `autorizacao` | `null` |
| `updated_at` | `2026-12-05 19:59:21` |

`tefRepository.consultarPendentes` filtra `WHERE status = 'pendente'`.  
`TefManager._criarBootstrapSeguranca` coloca essas linhas em `linhasParaBloqueio` → `blockedIdentities` → `securityState=BLOCKED` se `length > 0`.

**Efeito 01C / Host:** com `blockedIdentities` contendo `"20"`, o Host **recusa todo `TX_START`** (fail-closed), alinhado ao teste  
`01C: Native Host recusa TX_START com identidade externa inconclusiva` — o mesmo gate; aqui a identidade vem da **fila clássica de pendentes**, não necessariamente de op. externa.

Outras linhas relevantes (não entram sozinhas em `listarTransacoesPendentes`):

| id | status | tipo | nota |
| ---: | --- | --- | --- |
| 19 | `erro` | `pix_tef` | TEF-19 / venda 105 (TEF-60); **não** é `pendente` |
| 17 | `nao_realizada` | `cartao_credito` | finalizada no critério do repositório |

Venda **105** hoje está `cancelada` no banco (readonly); TEF **20** permanece `pendente` órfã (sem `venda_id`).

### 2.3 Histórico observability (`destaxa-nativehost-observability.jsonl`)

| Quando (UTC) | Evento | Interpretação |
| --- | --- | --- |
| 2026-12-05T21:26:07Z | `HOST_READY` → kill motivo **`bootstrap de segurança falhou`** → `CRASHED` | Bootstrap pós-ready **não** confirmou; Host abatido pelo client (`DestaxaNativeHostClient`) |
| 2026-12-07T01:55:36Z | `TX_START` → `ok:false` `HOST_SECURITY_OPERATION_BLOCKED` (21 ms) | Gate de segurança; **sem DLL** (falha imediata) |
| 2026-12-07T01:58:22Z | idem (11 ms) | Repetição do bloqueio |

PIDs do dia 07 batem com sessões Electron de startup (ex. `81892` ~ sessão PERF `941a289f`), não com um ciclo de homologação documentado.

**O que falta para fechar 100% o ramo textual de cada TX_START histórico:** o observability não persiste `error.message` nem o snapshot de `blockedIdentities`/`permit` naquele request. Ainda assim, com **id 20 pendente** no banco oficial, o ramo (1) é **necessário e suficiente** para bloquear qualquer `TX_START` em Host bootstrapado a partir desse estado.

### 2.4 Correlação Recovery 01C

| Camada | Papel |
| --- | --- |
| Recovery / `garantirRecuperacao` + `_pendencias` | Detecta ops externas inconclusivas e reconciliação incompleta |
| 01C (`_criarBootstrapSeguranca`) | **Projeta** externas inconclusivas também em `blockedIdentities` (corrige bypass auditado em AUDIT-01) |
| Host `_autorizarOperacaoTransacional` | Se mapa bloqueado ≠ vazio → **não** inicia nova cobrança (`TX_START`) |

**Nesta máquina, o bloqueio atual não depende só de 01C:** a pendência **clássica id=20** já basta. 01C reforça o mesmo comportamento para externas; não é um “falso positivo” do Host — é o **contrato fail-closed** operando.

Bootstrap crash (05/12) é **outra falha**: provider/claims/IPC/timeout/chave cripto na montagem do documento — log só tem o motivo genérico do kill. Startup recente já registrou `TEF_RECONCILIACAO_SEGREDO_AUSENTE_OU_INVALIDO` (sessões PERF); se a descriptografia de `payload_retorno` falhar em `listarTransacoesPendentes`, o provider do bootstrap **rejeita** e o client mata o Host (“bootstrap de segurança falhou”). Isso é hipótese **compatível**, não prova única do evento 05/12 (mensagem fina ausente).

---

## 3. PinPad — `.conf`, CDS e COM4/COM5

### 3.1 Configuração CDS (fonte de verdade do ERP)

Readonly `tef_pinpads` id=1:

| Campo | Valor |
| --- | --- |
| fabricante / modelo | Gertec / **PPC930** |
| codigo | `GERTEC_PPC930` |
| `porta_com` | **`COM4`** |
| habilitado / ativo | 1 / 1 |
| `status` (coluna CDS) | `desconhecido` |
| `ultima_conexao` | `null` |

`configuracoes.tef_ativo` = `"false"` (chave avulsa; não redefine a porta).

Evidências históricas alinhadas a COM4: `SPRINT-51.61/precheck.json`, `MRT-50.65-INICIALIZACAO.md`, `TEF-DESTAXA-PRIMEIRA-VENDA/*` — na época PnP também marcava **COM4=OK**.

### 3.2 `.conf` Destaxa (Client)

Arquivo: `C:\VBI\V$Pague\Client\V$PagueClient_Destaxa_LojaACB_TACB0139.conf`  
(mtime 2026-12-07 10:00:04; recebido na ativação do Client — log V$Pague).

Extração de strings (readonly):

| Achado | Detalhe |
| --- | --- |
| Identidade loja/terminal | `LojaACB`, `TACB0139` |
| Modelos PinPad no pacote | `PPC-930`, `PPC-940`, `PPC920`, `PPC900`, … |
| Serial XML embutido | `VeSCommSerialConfiguration` baud **19200**, 8N1 — **sem** tag `COMn` |
| Automação | listen **60906**; server Destaxa **60410** (rede, não PinPad) |
| Literais `COM3`/`COM4`/`COM5` | **0 ocorrências** no `.conf` |

**Conclusão:** a porta Windows do PinPad **não** está escolhida pelo `.conf` Destaxa; quem aponta COM no CDS é `tef_pinpads.porta_com`. O Client usa o dispositivo conforme sua própria descoberta/config UI + serial profile.

### 3.3 Runtime Windows (hoje)

| Porta | Friendly name | Status PnP | Em `Win32_SerialPort` |
| --- | --- | --- | --- |
| **COM5** | PPC-920/930 CDC USB-to-Serial | **OK** | **Sim** (único listado) |
| **COM4** | PPC-920/930 CDC USB-to-Serial | **Unknown** | Não |
| **COM3** | PPC-920/930 CDC USB-to-Serial | **Unknown** | Não |

Mesma família USB `VID_1753` / `PID_C902` (Gertec). Instâncias distintas (`…&3` OK em COM5; `…&4` Unknown COM4; outro path COM3).

### 3.4 Separação config × driver × identificação

| Camada | Estado | Problema? |
| --- | --- | --- |
| Identificação de produto | Gertec PPC-920/930 / PPC930 | **OK** (CDS + PnP + strings `.conf`) |
| Driver/PnP ativo | Interface saudável em **COM5** | **OK** em COM5; COM4 residual/ghost |
| Configuração CDS | `porta_com=COM4` | **Desatualizada** vs PnP atual |
| `.conf` Destaxa | Sem `COMn` | **Não** é a origem da divergência COM4/COM5 |
| Runtime CDS→PinPad | Não exercitado nesta sprint | Comunicação **não** verificada (proibido) |

**Divergência COM4/COM5:** reenumeração USB-CDC deixou o caminho **operacional em COM5**, enquanto o cadastro homologado/histórico e o CDS continuam em **COM4**. COM4/COM3 `Unknown` são nós PnP órfãos/inativos — não “segundo PinPad pronto”.

---

## 4. Configuração vs runtime (Host)

| Tipo | Evidência | Natureza |
| --- | --- | --- |
| **Estado persistido (config/dados)** | `tef_transacoes.id=20` `pendente`; `tef_pinpads.porta_com=COM4` | Bloqueia `TX_START` / aponta porta errada |
| **Runtime Host** | Host **ausente** agora; eventos 05/12 crash bootstrap; 07/12 `TX_START` bloqueado em ms | Gate de segurança + falhas de bootstrap |
| **Runtime PinPad/OS** | COM5 OK; COM4 Unknown | Enumeração diferente da config CDS |
| **Contrato 01C** | Código + testes unitários | Comportamento **esperado** fail-closed; não é bug do Host perante mapa bloqueado |

---

## 5. Plano mínimo de correção (NÃO executar agora)

Ordem sugerida **após autorização do PO** (sem TX até o Host estar limpo):

1. **Resolver identidade `20`** (administrativo/reconciliatório autorizado): classificar e encerrar a pendência `pix_tef` órfã para ela **sair** de `status='pendente'` / `blockedIdentities` — **sem** nova cobrança automática.  
2. **Revalidar chave/segredo TEF** se bootstrap voltar a falhar na montagem/descriptografia de payloads (`TEF_RECONCILIACAO_SEGREDO_*`).  
3. **Alinhar PinPad:** confirmar no Device Manager qual instância responde; atualizar `tef_pinpads.porta_com` para a porta **OK** (hoje **COM5**, se for a física em uso) **ou** estabilizar o USB para voltar a COM4 como no histórico — uma decisão explícita, não as duas.  
4. **Limpar nós PnP Unknown** (COM3/COM4) só com procedimento de OS/driver, sem “testar cartão”.  
5. Pré-check readonly: bootstrap `VALIDATED` ou `BLOCKED` com mapa **vazio** para novas cobranças; só então autorizar 1 CRT/PIX.  
6. Melhoria opcional de telemetria (sprint futura): logar `error.message` + `blockedCount`/`blockedIds` no observability quando `HOST_SECURITY_*`.

**Não** subir timeout, **não** ampliar `OPERACOES_REAIS_PERMITIDAS`, **não** emitir permit para “furar” o gate com id 20 pendente.

---

## 6. Critérios de aceite

| Critério | Status |
| --- | --- |
| Causa específica do bloqueio de segurança (ou lacuna exata) | **Atendido** — id **20** `pendente` → `blockedIdentities` → bloqueio de `TX_START`; lacuna: mensagem fina por evento no jsonl |
| Porta PinPad configurada fundamentada | **Atendido** — CDS **COM4**; OS atual **COM5 OK**; `.conf` sem `COMn` |
| Separação config × runtime | **Atendido** (§4) |
| Plano mínimo de correção | **Atendido** (§5) — **sem execução** |

**Parar após o diagnóstico. Não executar correções nem testes financeiros.**

---

## 7. Referências

- `backend/services/tef/destaxa/DestaxaNativeHost.js` — `_autorizarOperacaoTransacional`  
- `backend/services/tef/TefManager.js` — `_criarBootstrapSeguranca`  
- `backend/services/tef/tefRepository.js` — `consultarPendentes` (`status='pendente'`)  
- `tests/tef/destaxa-recovery-01c-bootstrap-externas.test.js`  
- `%LOCALAPPDATA%\CDS-SISTEMAS\logs\destaxa-nativehost-observability.jsonl`  
- `C:\VBI\V$Pague\Client\V$PagueClient_Destaxa_LojaACB_TACB0139.conf`  
- `docs/homologacao/tef/DESTAXA-TESTES-01/RELATORIO-PRECHECK-PIX-DEBITO-CREDITO.md`  
- `docs/homologacao/tef/SPRINT-51.61/precheck.json` · `MRT-50.65-INICIALIZACAO.md`  
