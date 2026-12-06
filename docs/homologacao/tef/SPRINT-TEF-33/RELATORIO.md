# TEF-33 — Driver EST Destaxa server-side + preparação operacional

**Data:** 2026-12-01  
**Alvo:** venda **87** / TEF **15** (R$ 1,00 débito · NSU 2906 · Auth 211139)  
**EST real:** **não executado**  
**Flag comercial:** `estornoComercialHabilitadoNoCds=false` (inalterada)

---

## A) Causa raiz de `TEF28_EST_AMBIENTE_SEM_DRIVER`

O CRT real desta homologação usa **`DestaxaHostBridge`** (TEF Native Host em processo isolado).  
`resolverDriverEstTef28ServerSide` só aceitava DLL **in-process** via `bridge._nativo.exports` + `criarDriverTransacaoNativo`.

No HostBridge **não há** `_nativo.exports` no processo principal (por desenho). Resultado: falso `TEF28_EST_AMBIENTE_SEM_DRIVER`, **permit não consumido** (correto sob TEF-29).

Não era ausência do instalador Destaxa no disco: a DLL oficial está resolvida em:

`resources/tef/destaxa/win-x64/libdll-integracao-tef.dll` (`diagnosticarResolucao` → `DLL_PRESENTE`, arch x64).

O componente faltando na **resolução EST** era o adapter de contrato sobre a **mesma ponte** do CRT (`DestaxaHostBridge`), não um segundo driver inventado.

---

## B) Correção aplicada

| Item | Detalhe |
|------|---------|
| Componente oficial | `DestaxaHostBridge` → `DestaxaNativeHost` (cliente compartilhado do `TefManager`) → DLL Destaxa via `destaxaDllResolver` |
| Código | `criarDriverEstFromBridge` monta `{ inicia, continua, finaliza }TransacaoDestaxa` sobre o HostBridge (ou exports in-process, se existirem) |
| Resolução | `resolverDriverEstTef28ServerSide` obtém bridge via `obterAdapter({ executionMode: 'native-host', hostClient: obterClienteCompartilhado() })`, exige `dllLoaded` após `load` se necessário |
| Frontend | **não** envia caminho de DLL nem objeto driver |
| Gates | globais OFF; `estornoComercialHabilitadoNoCds=false` |
| Diagnóstico | `diagnosticarDisponibilidadeDriverEstTef28` + rota `GET /api/tef/homologacao-tef28/driver-est/diagnostico` — só STATUS; **sem** inicia/continua/finaliza; **sem** consumir permit |
| Status UI | `/estorno/status` expõe `driver_est` com `bridgeDisponivel`, `dllLoaded`, `fonte`, contrato |

Mock/driver de teste: **somente** com `ambienteTesteHomologacao=true` (harness).

---

## C) Verificação

### Testes automatizados (mock)

| Suite | Resultado |
|-------|-----------|
| `tef-33-driver-est-host-bridge.test.js` | **6 ok** |
| `tef-33-preparacao-operacional-venda87.test.js` | **6 ok** |

Cobertura: contrato HostBridge → driver EST; diagnóstico sem TX financeira; `dllLoaded=false` ⇒ SEM_DRIVER; resolver não devolve driver sem DLL; sem aceitar driver/DLL do body.

### Disponibilidade real

- DLL oficial presente (x64) no caminho do resolver do projeto.
- Native Host **no Electron** (com bootstrap de segurança do `TefManager`) é o processo correto para `dllLoaded` — o mesmo que já atendeu STATUS/CRT nesta máquina.
- Script isolado `diagnosticar-driver-est-tef33.js` em Node puro **não** valida `dllLoaded`: o host cai em `HOST_CRASHED` sem bootstrap criptográfico do Electron (esperado; não é o caminho de produção).
- App reiniciado com `DESTAXA_REAL_TRANSACTION_ENABLED=0` (User+Process) carregando o código corrigido.

**Não** declarar EST “pronto para PinPad” só porque o código compila: abra o modal da venda 87 → **Atualizar diagnóstico** e confirme `driver_est.pronto` + `dllLoaded=sim` no processo Electron antes da tentativa manual.

---

## D) Estado preservado (venda 87 / TEF 15)

| Campo | Valor |
|-------|-------|
| Slot | `TEF27-DEBITO` |
| Estado | `PRONTO_REVERSAO` |
| Permit EST | **`ISSUED`** (não consumido) |
| Permit PAGAMENTO | `CONSUMED` |
| NSU / Auth | `2906` / `211139` |
| Nova CRT | **não** |
| EST executado | **não** |
| Evento fiscal | **não** |

---

## E) Preparação operacional (já feita nesta sprint)

Gate User/Process `0`; sessão TEF-28 ativa; sync CRT→ledger 87/15; menu `tef28_homologacao`.  
Evidência prep: `evidencia-preparacao-tef33.json`.  
Evidência driver: `evidencia-driver-est-tef33.json` + script `diagnosticar-driver-est-tef33.js`.

---

## Arquivos

| Arquivo | Papel |
|---------|--------|
| `destaxaEstPdvService.js` | `criarDriverEstFromBridge`, diagnóstico, resolver HostBridge, status |
| `backend/rotas/tef.js` | `GET /homologacao-tef28/driver-est/diagnostico` |
| `pdvTefEstornoUi.js` | Exibe bridge/dllLoaded no modal |
| `tests/tef/tef-33-driver-est-host-bridge.test.js` | Contratos sem TX financeira |
| `diagnosticar-driver-est-tef33.js` | Probe de resolução DLL + contrato (host pleno só no Electron) |

---

## Única ação manual restante

Com o Electron já no código TEF-33: Histórico → venda **87** → EST → **Atualizar diagnóstico** → se `dllLoaded=sim` e fonte `native_host_bridge` → checkbox → **Iniciar EST homologação TEF-28** (PinPad).  
Esta sprint **não** executou esse passo.
