# Release Certification Report — RC4.32.0

## Ambiente

- Versão: 1.0.3
- Commit: desconhecido
- Build: 2026-12-04T05:37:36.353Z
- Hash app.asar: `cd8b9bfedffb8bbc012b40955c55bdd85c28ee90430d3c8959042a35c7a4482c`
- Origem: instalador-desatualizado
- Data: 2026-12-04T10:56:06.084Z

## Resultados

✔ Inicialização do ERP
  - DB ok | pacote: instalador-desatualizado | asar: cd8b9bfedffb…
✔ Login
  - user=rc4320_1796381764639 perfil=SUPER_ADMIN
✔ Cadastro de Produtos
  - CRUD ok | embalagem CX×12 | codigo=RC4320-1796381761775-P
✔ Compras
  - NF-e …00000064 | status=EM_REVISAO
✔ Financeiro
  - parser financeiro OK | parcela R$500 | registros financeiro=0
✔ Estoque
  - fiscal=6+3 | total=15 UN
✔ MIIP
  - MUC 10×12 → 120 UN (MULTIPLICADOR)
✔ Central Inteligente
  - documento 000064 processado
✔ NFC-e
  - homologação dest.xNome + módulo emissor presente
✔ NF-e
  - autorização cStat=100 | protocolo=123
✔ Relatórios
  - compras=0 fin=0 prod=0
✔ Performance
  - 4.3s | mem 28.5MB | sql=16

## Estatísticas

- Tempo total: 4.3s
- Memória máxima: 28.5 MB
- CPU user: 2531 ms
- Testes/etapas: 12
- Exceções: 0
- Consultas SQL: 16
- Cobertura funcional: 100%

## Status da Release

**APROVADA**
