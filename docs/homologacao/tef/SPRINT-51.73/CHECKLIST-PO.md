# Checklist Product Owner — Sprint 51.73

**Uso:** revisão antes do contato / formulário Destaxa.  
**Não** executar CRT, PIX, débito, crédito, NativeHost, DLL ou PinPad a partir deste checklist.

---

## A. Ações administrativas (hoje / amanhã cedo)

| # | Ação | Status no repositório | Feito? |
| ---: | --- | --- | --- |
| 1 | Preencher CNPJ em `SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md` | Placeholder aberto | ☐ |
| 2 | Enviar o texto ao canal Destaxa (WhatsApp 0800 123 6398, opção 5 — Integração, conforme `leia-me` do pacote) | Texto pronto; **envio não arquivado** | ☐ |
| 3 | Arquivar neste pasta (ou anexo versionado): data, canal, protocolo/ID da mensagem, destinatário | AUSENTE | ☐ |
| 4 | Ao receber resposta escrita D-02…D-09, anexar PDF/e-mail/print e atualizar `MATRIZ-PENDENCIAS.md` (ABERTO → RESPONDIDO) | Aguardando envio | ☐ |
| 5 | **Não** preencher o formulário Google como “pacote certificado” enquanto a matriz 51.72/51.73 marcar 0 prontos | Orientação vigente | ☐ |

---

## B. O que já pode mostrar na reunião (evidência existente)

| Item | Onde abrir |
| --- | --- |
| Roteiro 25 testes | `SPRINT-51.71/ROTEIRO-OFICIAL.md` |
| Prontidão / bloqueios | `SPRINT-51.72/MATRIZ-PRONTIDAO.md`, `DEPENDENCIAS-E-BLOQUEIOS.md` |
| Texto a enviar | `SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md` |
| NSU 2338 (venda 66) | `SEGUNDA-TENTATIVA/RELATORIO-EXECUCAO.md` + `venda-http-resultado.json` |
| Confirmação `finaliza(0)` TX3 | `SPRINT-51.47/RELATORIO-EXECUCAO.md` + `resultado-execucao.json` |
| NSU 2348 (venda 67) | `SPRINT-51.53/RELATORIO.md` + `diag-raw.json` |
| Matriz desta sprint | `SPRINT-51.73/MATRIZ-EVIDENCIAS.md` |

---

## C. Pendências objetivas ( Lacunas )

### Documentais Destaxa
1. Resposta escrita **D-02** (formato `transacao_data`).
2. Resposta escrita **D-03** (entrada EST / coleta 99 / retornos / cartão+PIX).
3. Resposta escrita **D-04** (PRE).
4. Resposta escrita **D-05** (captura).
5. Resposta escrita **D-06** (PIX DLL).
6. Resposta escrita **D-07** (CPF PinPad).
7. Resposta escrita **D-08** (multi-transação).
8. Resposta escrita **D-09** (sequencial diário).
9. Protocolo de envio arquivado (data/canal/ID).

### Evidência operacional ausente para o formulário
10. Três CRT adicionais do teste 01 (cota 5; NSU 2349+ **ausentes**).
11. Valores distintos exigidos pelo roteiro (gate atual só R$ 1,00).
12. Arquivos de via impressa (PDF/PNG) para 2338 e 2348 — só texto em JSON.
13. Print ou vídeo do teste 08 (credencial).
14. Evidência física dos testes 15, 18, 19, 20, 21.
15. Qualquer evidência dos testes 02–07, 09–14, 16–17, 22–25.

### Fora do escopo desta manhã (não misturar)
- Habilitar EST / PIX DLL / PRE / sequencial **sem** resposta Destaxa.
- Homologação física sem autorização explícita.
- WIP CDS-STARTUP / IBS-CBS.

---

## D. Decisão recomendada para “amanhã cedo”

| Se o objetivo for… | Fazer |
| --- | --- |
| Destravar contrato (EST/PIX/PRE/…) | Enviar pendências formais e arquivar protocolo |
| Preencher formulário completo | **Adiar** — 0/25 prontos; faltam D-02…D-09 + homologação física + cota débito |
| Mostrar progresso parcial | Usar seção B (2 CRT + matrizes) e declarar explicitamente “parcial / não certificado” |
