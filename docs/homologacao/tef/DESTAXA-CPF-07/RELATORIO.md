# DESTAXA-CPF-07 — CPF sob solicitação do operador

**Data:** 2026-12-18  
**Tipo:** implementação PDV + testes isolados  
**Escopo:** coleta de CPF somente quando o operador solicita (F5), na modalidade já configurada pelo proprietário.

---

## Veredito

| Item | Status |
|---|---|
| Remoção do modal automático no início / nova venda | **Feito** |
| Atalho F5 (livre no PDV) | **Feito** — `preventDefault` evita reload do browser |
| TECLADO → modal existente direto | **Feito** |
| PINPAD → `POST /tef/cpf/coletar-pinpad` + confirmação no PC | **Feito** |
| CPF único / snapshot / NFC-e | **Preservado** |
| CRT / PIX / TEF financeiro | **Não alterados** |
| Homologação física PinPad/DLL | **Não declarada** (só mock/simulação) |

---

## Decisão F5

| Tecla | Uso prévio no PDV |
|---|---|
| F1 | Buscar |
| F4 | Quantidade |
| **F5** | **Livre** → adotada para CPF |
| F7 | Fechar Caixa |
| F8 | Desconto |
| F9 | Entrega |
| F10 | Finalizar |
| F11 | Aparência |
| ESC | Cancelar |

Chip no rodapé: `F5 CPF` em `frontend/pdv/pages/pdv.html`.

---

## Arquivos alterados

| Arquivo | Alteração |
|---|---|
| `frontend/pdv/js/pdv.js` | Remove oferta automática; F5 → `solicitarCpfConsumidorManualPdv`; PinPad com confirmação CONFIRMAR/CORRIGIR/CANCELAR antes de associar; Alterar badge usa o mesmo fluxo |
| `frontend/pdv/pages/pdv.html` | Chip `F5 CPF` |
| `backend/services/pdv/pdvCpfConsumidorLogica.js` | `deveOferecerColetaInicioVenda` sempre `false`; novos `resolverAcaoSolicitacaoManualCpf` e `resolverConfirmacaoCpfPinpad` |
| `tests/tef/destaxa-cpf07-solicitacao-operador.test.js` | **Novo** — 14 critérios de aceite |
| `tests/tef/destaxa-cpf04-consumidor-config-fiscal.test.js` | Ajuste: início de venda não oferece mais coleta automática |
| `docs/homologacao/tef/DESTAXA-CPF-07/RELATORIO.md` | Este relatório |

---

## Comportamento

1. Operador pergunta ao cliente se deseja CPF na nota.  
2. Se sim → **F5**.  
3. Sistema lê `pdv_solicitar_cpf_consumidor`:  
   - `solicitar=false` → toast informativo; sem coleta.  
   - `TECLADO` → abre `cpfTecladoModal` (existente).  
   - `PINPAD` → chama `/tef/cpf/coletar-pinpad` (origem `pdv_f5_operador`) e, com CPF válido, pergunta **“O CPF está correto?”** no computador.  
4. Confirmar associa a `window.__pdvCpfConsumidorVenda` / `cpf_cnpj_nota`. Corrigir recolhe. Cancelar descarta.  
5. Sem confirmação intermediária “Deseja informar…?”. Sem terceira modalidade.

---

## Testes executados (resultado real)

```text
node tests/tef/destaxa-cpf07-solicitacao-operador.test.js
→ Resultado CPF-07: 14 ok, 0 falha(s)

node tests/tef/destaxa-cpf04-consumidor-config-fiscal.test.js
→ Resultado CPF-04: 14 ok, 0 falha(s)

node tests/tef/destaxa-cpf02-ciclo-pinpad.test.js
→ Resultado: 15 ok, 0 falha(s)
```

Banco isolado / asserts de fonte e mocks de ciclo CPF. Sem escrita destrutiva no banco oficial.

---

## Evidências de fluxo (código / simulação)

| Fluxo | Evidência |
|---|---|
| TECLADO | Fonte: F5 → `mostrarModalColetaCpfTecladoPdv` / `#cpfTecladoModal` |
| PINPAD simulado | CPF-02 ciclo mock 99→00 + UI `#cpfPinpadConfirmacaoModal` |
| Confirmação PC | Botões Confirmar / Corrigir / Cancelar; associação só no Confirmar |
| CRT / PIX | Allowlist `OPERACOES_REAIS_PERMITIDAS = ['CRT']`; coleta `['CPF']`; sem mudança em orquestradores financeiros |

---

## Pendências de homologação física

- Coleta real no PinPad (DLL / NativeHost / V$Pague) **não** executada neste ticket.  
- Confirmação no equipamento **não** implementada (sem documentação oficial no escopo).  
- Não declarar homologação física aprovada com base em mocks.

---

## Restrições respeitadas

Sem alteração de CRT/PIX/TEF financeiro; sem migrations; sem SEFAZ; sem TX reais; sem mudança de usuários/permissões; contrato CPF-02…06 preservado (campo único, snapshot, limpeza entre vendas).
