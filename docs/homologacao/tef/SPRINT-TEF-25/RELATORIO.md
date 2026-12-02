# TEF-25 — Integração EST ao PDV em modo bloqueado

**Data:** 2026-12-01  
**Modo:** UI + backend mock · **EST real bloqueado** (`estornoComercialHabilitadoNoCds=false`)  
**Restrições:** sem CRT/EST real · sem TEF-14/venda 86 · sem banco oficial · sem SEFAZ · sem commit

---

## Resumo

PDV preparado para o fluxo EST **mockado**, com gate no **backend**. Tentativas de contorno pelo frontend são recusadas. Iniciar EST **não** cancela a venda.

---

## Ponto de entrada no PDV

1. **Histórico de vendas** → menu ações → **“Estorno TEF (EST — mock/bloqueado)”** (`vendasHistoricoUi.js` + `abrirEstornoTefPdv`).
2. **Cancelar venda** com TEF aprovada (TEF-23) → avaliação bloqueia comercial → abre modal EST.
3. **Cancelar pagamento TEF na venda em andamento** (`POST /tef/cancelar` sem confirmação) → oferece modal EST mock.

APIs:

- `GET /api/tef/estorno/status` — bloqueio + estados + desenho persistência  
- `POST /api/tef/estorno/iniciar` — mock somente com `modo=mock` + `confirmar_operador=true`

---

## Evidência de bloqueio no backend

`destaxaEstPdvService.iniciarEstornoPdv`:

- lê `estornoComercialHabilitadoNoCds` (sempre false nesta etapa);
- rejeita `forcar_real` / payloads de contorno (`DESTAXA_EST_CONTORNO_RECUSADO`);
- sem mock confirmado → `DESTAXA_EST_EXECUCAO_DESABILITADA`;
- `dll_chamada` sempre `false` no caminho atual;
- ciclo usa driver **mock** via `executarCicloEst({ permitirSimulacao: true })` — sem NativeHost/DLL.

---

## Arquivos alterados / criados

| Arquivo | Papel |
|---------|--------|
| `backend/services/tef/destaxa/destaxaEstPdvService.js` | **Novo** — gate + mock PDV + memória teste |
| `backend/rotas/tef.js` | Rotas `/estorno/status` e `/estorno/iniciar` |
| `frontend/pdv/js/pdvTefEstornoUi.js` | **Novo** — modal estados/mensagens/confirmação |
| `frontend/pdv/index.html` | Carrega UI EST |
| `frontend/pdv/js/vendas.js` | Cancelamento → EST se TEF bloquear |
| `frontend/pdv/js/pdv.js` | Oferece EST após cancel TEF não confirmado |
| `frontend/shared/js/vendasHistoricoUi.js` | Ação de menu EST |
| `tests/tef/tef-25-pdv-est-bloqueado.test.js` | Testes obrigatórios |
| `docs/.../SPRINT-TEF-25/DESENHO-PERSISTENCIA-FUTURA.md` | Persistência futura |
| `docs/.../SPRINT-TEF-25/RELATORIO.md` | Este relatório |

---

## Persistência futura

Ver `DESENHO-PERSISTENCIA-FUTURA.md`: bloco `estorno` em `payload_retorno` da TEF original; status `cancelado` só com `cancelConfirmed`; sem migração nesta sprint. Mock: Map em memória.

---

## Testes

| Suite | Resultado |
|-------|-----------|
| `tef-25-pdv-est-bloqueado.test.js` | **9 ok** |
| `tef-24-est-implementacao-ciclo.test.js` | **14 ok** |
| `tef-24-contrato-oficial-est.test.js` | **13 ok** |
| `tef-23-...` | **9 ok** |
| `tef-21-...` | **8 ok** |

---

## Pendências homologação física

1. Manter flag comercial **false** até PO/Destaxa.  
2. Wiring PinPad/Client real (pós H-EST-06).  
3. Persistência oficial após liberação.  
4. Evidência visual PinPad dos fluxos 4/5 da Biblioteca.  
5. Não usar TEF-14/venda 86 como alvo de EST real.

**Veredito:** PDV pronto para EST **mockado** · EST real **permanentemente bloqueado nesta etapa** · **não homologar fisicamente**.
