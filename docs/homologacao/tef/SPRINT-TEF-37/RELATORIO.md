# TEF-37 — GO explícito e controlado para EST real

**Data:** 2026-12-01  
**Alvo:** slot `TEF27-DEBITO` / venda **87** / TEF **15** / NSU **2906** / auth **211139** / R$ **1,00**  
**EST real nesta sprint (dev/testes):** **NÃO executado**  

Ver evidência: `evidencia-go-tef37.json`.

- GO one-shot servidor (`destaxaHomologacaoTef37GoEst.js`)
- Frase: `CONFIRMO GO TEF37 EST REAL VENDA87 TEF15 NSU2906`
- Rotas: `POST/GET /api/tef/homologacao-tef28/go-est-real`
- Sem GO → `TEF35_TX_START_AUTORIZADO_SEM_EXECUCAO`
- Código pronto para tentativa real após emissão do GO + confirmação manual
