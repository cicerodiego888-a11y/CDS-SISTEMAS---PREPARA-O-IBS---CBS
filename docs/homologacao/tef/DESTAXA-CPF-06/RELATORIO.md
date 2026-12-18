# DESTAXA-CPF-06 — Homologação visual ERP (CPF-04/05)

**Data:** 2026-12-18  
**Ambiente:** Electron oficial · banco `C:\ProgramData\MercantilFiscal\dados\mercadao.db` · API `127.0.0.1:3001`  
**Operador:** Diego · perfil `SUPER_ADMIN` (UI: Administrador)  
**Escopo:** validação visual/comportamental do que CPF-04/05 já entregaram — **sem** feature nova, migration, DLL, NativeHost, SEFAZ, TX TEF, commit/push ou alteração de usuários.

---

## Veredito

| Bloco | Resultado |
|---|---|
| Centro Config — Identificação do consumidor | **PASS** (visual) |
| Persistência config solicitar + TECLADO | **PASS** (visual + API) |
| Modalidade desabilitada com checkbox off | **PASS** (visual) |
| Auth PUT — só SUPER_ADMIN altera | **PASS** (automatizado) |
| PDV fluxo Teclado (oferta → digitar → badge Alterar/Remover) | **PASS** (visual) |
| Recuperação F5/Ctrl+R do CPF na venda | **PARCIAL** (código + observação; sem screenshot pós-reload com item) |
| Remover / Dispensar / limpeza entre vendas | **PARCIAL** (UI badge + código; clicks Remover/Dispensar sem evidência dedicada nesta sessão) |
| PinPad | **PASS UI-only** (caminho de código/modal; sem DLL/NH/V$Pague) |

Não declara homologação operacional TEF/PinPad real.

---

## Separação de evidências

### 1) Visual (screenshots)

Pasta: `docs/homologacao/tef/DESTAXA-CPF-06/evidencias/`

| # | Arquivo | O que prova |
|---|---|---|
| 01 | `01-cfg-cpf-desmarcado-pinpad.webp` / `01-centro-cfg-identificacao-consumidor.webp` | Centro Config · seção Identificação do consumidor |
| 02 | `02-cfg-cpf-marcado-pinpad.webp` | Checkbox ON · modalidade PinPad |
| 03 | `03-cfg-cpf-marcado-teclado.webp` / `03-cfg-cpf-teclado.webp` | Checkbox ON · modalidade Teclado |
| 04 | `04-api-put-cpf-teclado-ok.webp` | PUT console `solicitar:true` + `modalidade:'TECLADO'` OK |
| 05 | `05-cfg-persistido-teclado.webp` | UI hidratada após persistência (Teclado) |
| 06 | `06-cfg-modalidade-desabilitada.webp` | Checkbox off → select modalidade desabilitado |
| 08 | `08-pdv-modal-cpf-teclado.webp` | PDV modal teclado “Digite o CPF” |
| 09 | `09-pdv-badge-cpf-alterar-remover.webp` | Badge `CPF: 529.982.247-25` + **Alterar** + **Remover** |

Arquivos `computer-*.webp` na mesma pasta são capturas brutas de apoio (não numeradas no roteiro).

### 2) Automatizado

| # | Arquivo | O que prova |
|---|---|---|
| 07 | `07-auth-403-perfis.json` | PUT com JWT forjado: **ADMIN / OPERADOR / GERENTE → 403**; **SUPER_ADMIN → 200** + `modalidade: TECLADO` |

Perfis OPERADOR/GERENTE não existem como linhas de usuário no banco oficial desta loja; a prova usou tokens assinados com o secret JWT da aplicação (mesmo middleware `exigirSuperAdminAlteracao`).

### 3) Operacional / código (sem TX)

| Tema | Status | Nota |
|---|---|---|
| Persistência F5 da **config** no Centro | Observado | Após reload, reabrir Centro hidrata solicitar+TECLADO |
| Persistência F5 do **CPF na venda** | Código | `persistirVendaAbertaPdv` só grava se `carrinho.length > 0`; com carrinho vazio o snapshot é removido — reload sem item **não** restaura badge (comportamento esperado do snapshot) |
| Restauração com item | Código | Snapshot inclui `cpf_cnpj_nota`; `restaurarVendaAbertaPdv` + `aplicarUiVendaRestauradaPdv` reaplicam badge |
| Limpeza entre vendas | Código | `resetarContextoNovaVendaPdv` → `limparCpfConsumidorVendaPdv()` |
| Remover / Dispensar | Código + UI | Handlers em `pdv.js` (`btnRemoverCpfConsumidorPdv`, `btnCpfTecladoDispensar`, oferta Dispensar); badge Remover visível em `09` |
| PinPad real | **Fora de escopo** | Apenas UI/código (`modalidade: 'PINPAD'`, “Aguardando PinPad…”); sem DLL / NativeHost / V$Pague |

---

## Roteiro executado

1. ERP oficial com Diego (`SUPER_ADMIN`).
2. Centro Config → Identificação do consumidor: checkbox, PinPad/Teclado, disable da modalidade com off, persistência via PUT + hidratação UI.
3. Auth: matriz 403/200 no PUT `/api/configuracoes/pdv_solicitar_cpf_consumidor`.
4. PDV (Caixa Aberto): oferta Teclado → Informar → CPF `52998224725` → badge formatado com Alterar/Remover.
5. Tentativa de item + Ctrl+R para F5 recovery: interrompida (controle remoto abortado pelo operador após falha de estoque no primeiro item e antes de fechar o fluxo Trena).

---

## Restrições respeitadas

- Sem alteração de código de produto, migrations, usuários ou senhas.
- Sem commit/push.
- Sem cobrança/estorno TEF, sem SEFAZ, sem NativeHost/DLL.
- Banco oficial usado sob autorização explícita do operador (“use o banco oficial”).

---

## Pendências honestas (se quiser fechar 100% visual)

1. Screenshot pós-**Ctrl+R** com **item no carrinho** + CPF restaurado no badge.  
2. Screenshot do clique **Remover** (badge some + toast).  
3. Screenshot **Dispensar** na oferta/teclado (sem badge).  
4. Screenshot oferta PinPad (“Deseja informar o CPF no PinPad?”) — UI only.

Esses quatro pontos não invalidam o PASS dos blocos Centro Config, auth e fluxo Teclado já evidenciados.
