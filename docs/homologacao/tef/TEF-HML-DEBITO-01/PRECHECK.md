# TEF-HML-DEBITO-01 — Preparação do primeiro teste de débito (Teste 01 Destaxa)

**Tipo:** verificação **read-only** + classificação de prontidão  
**Data:** 2026-12-09  
**Escopo oficial alvo:** 5 vendas de **débito à vista**, valores variáveis (pós TEF-HML-VALOR-01/02)  
**Esta sprint:** **sem** Host/DLL/Client init operacional, **sem** permits/gates/leases/sessões emitidos, **sem** TX/estorno, **sem** alteração de banco/chave/config, **sem** commit/push  

**Não declara** vendas aprovadas nem homologação Destaxa concluída.

---

## Legenda

| Status | Significado |
|---|---|
| **OK** | Condição verificada e adequada para o próximo passo autorizado |
| **PENDENTE** | Existe base, mas falta confirmação operacional ou ação autorizada futura |
| **BLOQUEADO** | Impede as 5 vendas reais até decisão/ação explícita |

---

## Etapa 1 — Verificação read-only

| # | Item | Status | Evidência |
|---|---|---|---|
| 1 | Fingerprint vigente `abfd6c4be7598aa8` | **OK** | KEY-03 `PRECHECK_CRIPTO_OK`; store ativo SHA-256 `f7565c7feae1254238c8b78fcc2c45656e1b5d122dd1df1badf16b3a1f8b6060` (prefixo `f7565c7f…`) |
| 2 | V$Pague Client | **OK** | Processo `VSPagueClient` pid **58444**, path `C:\VBI\Java\bin\VSPagueClient.exe`, iniciado 2026-12-09 ~07:54; TCP listen (ex.: 60603/60906). **Não** reiniciado por esta sprint |
| 3 | Arquivos `.conf` | **OK** | `C:\VBI\V$Pague\Client\V$PagueClient_Destaxa_LojaACB_TACB0139.conf` presente (89 165 bytes, sha16 `c06e591531dddc3c`, mtime 2026-12-08). Formato serializado Java (não texto plano); não alterado |
| 4 | DLL Destaxa 1.83 x64 | **OK** | `resources\tef\destaxa\win-x64\libdll-integracao-tef.dll` size **136782**, SHA-256 `65972ACA…D69279` = `destaxaBinarios.js` win-x64. **Não** carregada (koffi/Host não iniciados) |
| 5 | COM5 cadastrada / disponível | **OK** | Win32: `COM5` = `PPC-920/930 CDC USB-to-Serial Port (COM5)`, PnP **Status=OK** (VID_1753&PID_C902) |
| 6 | PinPad Gertec PPC-920/930 | **OK** | Identidade PnP/COM acima. Portas fantasma **COM3/COM4** Status=Unknown (risco histórico de bind errado — monitorar na execução) |
| 7 | Modalidade débito + mapeamento CDS | **OK** | Código: `cartao_debito`/`debito` → CRT Destaxa `transacao_tipo_cartao=Debito`, pagamento `A vista` (`destaxaProtocolo`); slot TEF-28 `TEF27-DEBITO`; `OPERACOES_REAIS_PERMITIDAS=['CRT']` |
| 8 | Logs existentes | **OK** | Preservados (não apagados): `C:\VBI\V$Pague\Client\logs\vspague-client.log`, archived 2026-12-04…08, `V$PagueClient_Destaxa_*.log`. Sem purge nesta sprint |
| 9 | Impressão de comprovantes | **PENDENTE** | Conf contém campos de comprovante/impressora (`is_comprovante_*`, `ib_pinpad_impressora`, `is_impressora` no schema). CDS persiste `transacao_comprovante_1via/2via` pós-aprovação. **Não** houve teste de impressão física nesta sprint |

### Observações de ambiente (RO)

- Gate `DESTAXA_REAL_TRANSACTION_ENABLED`: Process/User/Machine **vazios** nesta estação (equivalente a OFF para o sync atual).
- Client já estava em execução **antes** desta auditoria; a sprint **não** o iniciou.
- Conf não expõe literais ASCII `COM5` (binário); associação PinPad↔COM5 comprovada no SO.

---

## Etapa 2 — Autorização (estado atual — sem ampliação)

| Controle | Estado | Classificação |
|---|---|---|
| `OPERACOES_REAIS_PERMITIDAS` | Somente `CRT` | **OK** — **não** ampliado |
| `DESTAXA_REAL_TRANSACTION_ENABLED` | OFF / vazio | **PENDENTE** para caminho gate contínuo **ou** usar TEF-28 com gate OFF |
| `LIBERACAO_OPERACIONAL_ATIVA` (TEF-27) | `false` | **BLOQUEADO** para plano TEF-27 “liberado” |
| Permits / leases / sessão TEF-28 | **Não emitidos** nesta sprint | **BLOQUEADO** até sprint de ativação autorizada |
| NativeHost / INIT_CLIENT / LOAD DLL | **Não iniciados** | **OK** (restrição cumprida); **PENDENTE** para execução real |
| Estorno / PIX / crédito | Fora do Teste 01 | **OK** — não liberados |

Nenhum permit, lease, sessão, gate ou Host foi criado/ligado por esta sprint.

---

## Etapa 3 — O que falta para as 5 vendas de débito

### Bloqueios / pré-requisitos obrigatórios (próximas sprints)

1. **Autorização PO explícita** para **5× CRT débito à vista reais** (valores do roteiro Destaxa; valores variáveis já suportados no CDS).  
2. **Canal de autorização financeira** escolhido e ativado em sprint própria (um dos caminhos):  
   - **A)** Sessão TEF-28 + permits tipados `TEF27-DEBITO` (gate global OFF; confirmação manual / TEF-53), com capacidade para **5 cobranças** (rearme pós-quitação ou política documentada), **ou**  
   - **B)** Gate `DESTAXA_REAL_TRANSACTION_ENABLED=1` sob política PO (sem expandir catálogo de operações além de CRT).  
3. **Boot operacional** Electron ERP/PDV com chave `abfd6c4be7598aa8` (já validada no KEY-03 isolado) — **não** feito aqui.  
4. **NativeHost + INIT_CLIENT** sob autorização (DLL x64 já íntegra no disco).  
5. **Confirmar bind PinPad em COM5** no momento da TX (evitar COM3/COM4 Unknown).  
6. **Validar impressão** de comprovante cliente/loja após a 1ª TX aprovada (item ainda **PENDENTE**).  
7. Manter **TEF-27 `LIBERACAO_OPERACIONAL_ATIVA=false`** até revisão PO se o caminho escolhido for TEF-28/gate — não confundir com “liberar TEF-27 operacional” automaticamente.

### Já pronto (não impede o planejamento)

- Chave vigente e store íntegros.  
- Client V$Pague em execução + `.conf` presente.  
- DLL 1.83 x64 com hash oficial.  
- COM5 / PPC-920/930 visíveis no SO.  
- Mapeamento débito→CRT `Debito` / à vista.  
- Logs preservados.  
- Escopo de operações reais limitado a CRT.

---

## Resumo executivo

| Área | Status |
|---|---|
| Criptografia / fingerprint | **OK** |
| Client + conf | **OK** |
| DLL x64 1.83 | **OK** |
| PinPad / COM5 | **OK** (COM3/4 fantasma: atenção) |
| Modalidade débito | **OK** |
| Logs | **OK** (preservados) |
| Impressão comprovantes | **PENDENTE** |
| Autorização para 5 TX reais | **BLOQUEADO** (sem permits/gate/Host nesta sprint) |

**Atualização pós-ativação (mesma data):** sessão TEF-28 **ATIVA** — ver `ATIVACAO.md` e `EVIDENCIA-TEF28-ATIVADO.json`. Operador pode iniciar as 5 vendas no PDV. Ainda **sem** declarar vendas aprovadas / homologação concluída.

---

## Confirmações de restrição (PRECHECK original)

| Restrição | Cumprida |
|---|---|
| Sem transações / estornos | Sim |
| Sem iniciar Host / DLL load / Client (por nós) | Sim |
| Sem emitir permits / gates / leases / sessões | Sim (na etapa PRECHECK; ativação documentada em `ATIVACAO.md`) |
| Sem alterar banco / migrations / chaves / configs | Sim |
| Sem apagar logs | Sim |
| Sem commit / push | Sim |
| Worktree preservada | Sim |

**Fim TEF-HML-DEBITO-01 PRECHECK.**
