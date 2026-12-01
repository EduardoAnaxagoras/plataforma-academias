# Análise do plano: lacunas, riscos e o que mudou no produto por causa deles

Leitura crítica do documento "Plataforma SaaS para Academias de Bairro" (01/12/2026).
O plano é bom no essencial: paridade antes de novidade, validação antes de código, piloto em uma unidade, dados fictícios no desenvolvimento.
O que segue é o que falta, o que pode quebrar e o que já foi resolvido no código deste repositório.

Legenda: **[RESOLVIDO NO MVP]** já está implementado aqui · **[DECIDIR]** precisa de decisão de negócio · **[VALIDAR]** depende da dona ou de terceiros.

---

## 1. Lacunas críticas (podem matar o projeto)

### 1.1 "Cobrança livre, sem gateway obrigatório" esconde um problema regulatório e de custo
- Se o dinheiro do aluno passar por uma conta da plataforma antes de ir para a academia, a plataforma vira, na prática, uma subcredenciadora / instituição de pagamento. Isso traz exigências do Banco Central, risco de chargeback e responsabilidade solidária. **Não faça isso.**
- O modelo seguro: cada academia tem **a própria conta** no provedor (Asaas, Efí, Pagar.me, Mercado Pago, Iugu…) e a plataforma só usa a chave de API dela. O dinheiro nunca passa por vocês.
- "A academia escolhe o gateway" significa integrar e conciliar N provedores. No MVP, suporte **um provedor + pagamento manual** (dinheiro, maquininha própria, Pix direto na chave da academia). Segundo provedor só quando um cliente pagante exigir.
- Pix Automático (recorrência de Pix do BC, em vigor desde 2025) muda o jogo para inadimplência: priorize um provedor que já o suporte.
- **[RESOLVIDO NO MVP]** o código tem uma camada `PaymentProvider` com um provedor simulado (Pix copia-e-cola, boleto, cartão) e pagamento manual. Trocar pelo provedor real é implementar uma interface.
- **[DECIDIR]** qual provedor. Critérios: Pix Automático, subconta por academia, webhooks assinados, taxa, API de conciliação.

### 1.2 Cobrança errada destrói a confiança mais rápido que qualquer outra falha
O plano diz "conciliação e alerta de erro", mas não diz como. Os bugs clássicos de cobrança recorrente:
- **Cobrança duplicada** quando a rotina roda duas vezes ou o webhook chega repetido. **[RESOLVIDO NO MVP]** cobranças têm chave única por (matrícula, competência); webhooks têm chave única por id do evento e assinatura HMAC; pagamentos têm chave de idempotência.
- **Arredondamento** com valores em ponto flutuante. **[RESOLVIDO NO MVP]** todo valor é inteiro em centavos.
- **Fuso horário**: um pagamento às 23h30 de dia 10 vira dia 11 em UTC e o aluno aparece inadimplente. **[RESOLVIDO NO MVP]** datas de vencimento são `date` no fuso `America/Sao_Paulo`; instantes são `timestamptz`.
- **Pagamento parcial, a maior ou depois do cancelamento.** **[RESOLVIDO NO MVP]** a conciliação lista divergências (valor diferente, pago em cobrança cancelada, cobrança paga sem registro do provedor).
- **Meses de 28/29/30/31 dias**: matrícula no dia 31 vence em que dia de fevereiro? **[RESOLVIDO NO MVP]** o vencimento é limitado ao último dia do mês.

### 1.3 A internet da academia cai
Recepção sem internet = fila na porta, e o aluno culpa o sistema novo. O plano não fala de modo offline.
- **[RESOLVIDO NO MVP, parcial]** o QR do aluno é gerado no próprio celular (código rotativo de 30 s, estilo autenticador), então funciona sem rede no celular do aluno. A recepção tem entrada manual por código de 6 dígitos e busca por nome.
- **[PRÓXIMO PASSO]** fila local de check-ins na recepção que sincroniza quando a rede volta.

### 1.4 Wellhub e TotalPass não são uma integração técnica, são uma parceria
- Para acessar as APIs é preciso ser parceiro de software homologado. Isso tem processo, prazo e pode ser negado. O plano trata como "obrigatória" algo que não depende só de vocês.
- Se o check-in do agregador não for validado dentro da janela exigida, **a academia não recebe** por aquela visita. Um bug aqui custa dinheiro à dona.
- **[VALIDAR]** iniciar o pedido de parceria já na Fase 0, porque o prazo é deles. Até lá, a recepção registra check-in de agregador manualmente (o modelo de dados já tem a origem `wellhub` / `totalpass`).

### 1.5 Uma pessoa desenvolvendo e prometendo "suporte de verdade"
- O diferencial principal é suporte rápido. Com um desenvolvedor, cada incidente de madrugada compete com o desenvolvimento.
- **[DECIDIR]** escrever no contrato um SLA realista (ex.: resposta em até 4 h úteis, incidente de cobrança/acesso em até 1 h, das 6h às 22h). Prometer pouco e cumprir.
- **[RESOLVIDO NO MVP]** trilha de auditoria de toda ação sensível (quem liberou acesso, quem deu baixa em pagamento), que é o que mais reduz tempo de suporte ("quem mexeu nisso?").

### 1.6 Prazo da Fase 1 é otimista
Dois meses para nove módulos, incluindo cobrança recorrente real com conciliação, para um desenvolvedor, é apertado. Sugestão: o piloto começa com **alunos + planos + cobrança + check-in + app do aluno** e entra com fichas de treino e painel na segunda quinzena do piloto. Paridade com o SCA define o resto.

---

## 2. Lacunas de produto (a dona vai pedir no primeiro mês)

| Lacuna | Por que importa | Status |
|---|---|---|
| **Trancamento (congelar plano)** por viagem, lesão, cirurgia | Rotina diária em academia; sem isso a recepção volta para a planilha | **[RESOLVIDO NO MVP]** status `trancada` com datas; não gera cobrança nem permite check-in |
| **Regra de bloqueio por inadimplência** | Bloquear no 1º dia de atraso gera briga na porta; nunca bloquear gera calote | **[RESOLVIDO NO MVP]** carência configurável por academia; recepção pode liberar com justificativa registrada |
| **Plano vale em quais unidades** | Rede com 3 unidades: plano "Rede" vs "só Cajamar" | **[RESOLVIDO NO MVP]** plano por unidade ou rede inteira, validado no check-in |
| **Check-in em dobro** | Aluno passa duas vezes e infla o BI | **[RESOLVIDO NO MVP]** check-ins repetidos em 90 min são ignorados |
| **Login compartilhado na recepção** | Comum em academia; destrói a auditoria | **[DECIDIR]** troca rápida de usuário por PIN (próximo passo) |
| **Aluno esquece a senha** | Maior fonte de chamado de suporte em app de aluno | **[RESOLVIDO NO MVP]** login sem senha: CPF + código de uso único (em produção via WhatsApp/SMS/e-mail) |
| **Menores de idade** | LGPD exige consentimento do responsável; contrato assinado pelo responsável | **[RESOLVIDO NO MVP]** campo de responsável obrigatório para menores de 18 |
| **Atestado / PAR-Q** | Há legislação estadual sobre aptidão física; a dona pode exigir | **[VALIDAR]** regra de SP; campo de validade do atestado já existe na ficha |
| **Nota fiscal / recibo** | Aluno pede recibo; algumas academias emitem NFS-e (padrão nacional obrigatório desde 2026) | **[RESOLVIDO NO MVP]** recibo; **[VALIDAR]** NFS-e (provedores de pagamento costumam oferecer) |
| **Taxa de matrícula, desconto, pró-rata** | Toda academia usa pelo menos um | **[RESOLVIDO NO MVP]** taxa de matrícula e desconto por matrícula; **[DECIDIR]** pró-rata |
| **Comunicação por WhatsApp** | Lembrete de vencimento reduz inadimplência; é o canal real no Brasil | **[DECIDIR]** API oficial tem custo por conversa; precisa entrar na conta de margem |
| **Personal externo** | Já citado no plano como passe; hoje precisa ao menos de cadastro e check-in | Modelo de dados preparado (tipo de pessoa), tela fica para a Fase 4 |

---

## 3. Lacunas de negócio e jurídicas

1. **Conta de margem inexistente.** O próprio plano reconhece. Some: hospedagem (~R$ 150–400/mês no início), provedor de mensagens (WhatsApp/SMS por código de login e lembrete), horas de suporte, domínio, monitoramento, contador. Sem esse número, o piloto com "condição especial" pode virar prejuízo permanente.
2. **Preço por aluno ativo cria incentivo errado** para a dona manter cadastros inativos fora do sistema. Por unidade com faixa de alunos é mais previsível. **[DECIDIR]**
3. **Quem é dono do código.** O acordo de sócios precisa cessão de propriedade intelectual para a empresa *antes* do primeiro commit relevante, com vesting e cláusula de saída (incluindo o que acontece se a sócia sair da academia).
4. **Contrato de trabalho da sócia** pode ter cláusula de não concorrência ou de conflito de interesse. Se o piloto der errado, o emprego dela fica exposto. Isso precisa estar resolvido antes da conversa com a dona.
5. **Cancelamento do aluno segue o CDC.** Multa de fidelidade da academia com o aluno é regra da academia, mas o sistema precisa registrar o contrato aceito (versão, data, IP) para a academia se defender. **[RESOLVIDO NO MVP]** a matrícula guarda versão e data do aceite dos termos.
6. **LGPD em detalhe**: avaliação física e atestado são dados de saúde (sensíveis); biometria de catraca também. Tratar com base legal, acesso restrito e retenção definida. **[RESOLVIDO NO MVP]** acesso por papel com isolamento por academia no próprio banco (Row-Level Security), auditoria e exportação completa.
7. **Exportação de dados é promessa contratual.** Se é diferencial, precisa funcionar desde o primeiro dia, não "quando pedirem". **[RESOLVIDO NO MVP]** exportação completa em JSON e CSV pela própria dona, sem passar pelo suporte.
8. **Dependência de um único cliente que é empregadora da sócia.** Se a relação azedar, perde-se cliente e emprego ao mesmo tempo. A meta da segunda academia (Fase 3) deveria ter data.

---

## 4. Riscos técnicos e como a arquitetura responde

| Risco | Resposta no código |
|---|---|
| Vazamento entre academias (bug de `WHERE` esquecido) | Row-Level Security no Postgres: toda consulta roda com um papel sem privilégios e o id da academia na transação. Um `WHERE` esquecido devolve zero linhas, não dados de outra academia. Há teste automatizado disso. |
| Senha fraca / sessão roubada | Senhas com scrypt, sessões opacas revogáveis em cookie `HttpOnly` `SameSite=Lax`, limite de tentativas de login. |
| QR code printado e compartilhado | Código rotativo de 30 s assinado com segredo por aluno (TOTP); print vale no máximo 1 minuto. |
| Importação de planilha suja do SCA | Importador em dois passos: simulação com relatório de erros por linha (CPF inválido, data, valor, duplicado) e só depois gravação, tudo numa transação. |
| Banco lento com o tempo | Índices compostos por academia/unidade/data, busca por nome com trigramas e sem acento, paginação por cursor nas listas grandes. |
| Celular antigo do aluno | App web leve (PWA), sem dependência pesada, funciona em qualquer navegador moderno e pode ser instalado na tela inicial. |
| Erros silenciosos | Log estruturado com id de requisição; rota `/health`; respostas de erro padronizadas. Em produção, ligar a um serviço de alertas. |

---

## 5. O que apareceu só construindo e testando

Coisas que o plano não tinha como prever e que já estão corrigidas:

| Descoberta | O que poderia dar errado | O que foi feito |
|---|---|---|
| **Migração com histórico** | Importar uma matrícula de 2024 faria o sistema gerar 20 mensalidades "em aberto" e bloquear o aluno na porta no primeiro dia | Matrícula importada guarda `billing_from` e só cobra a partir da migração; testado inclusive contra a rotina horária |
| **Webhook atrasado depois da correção manual** | A dona aplica o pagamento pela conciliação, o provedor reenvia o aviso, o aluno fica com crédito em dobro | A chave de idempotência é a cobrança do provedor, não o evento; webhook e correção manual usam a mesma |
| **Homônimos na recepção** | Dois "Carlos Pereira Fernandes" na mesma unidade; a recepção libera o errado | A busca do check-in mostra o final do CPF de cada um. Próximo passo: foto do aluno |
| **Celular do aluno sem HTTPS em rede local** | O navegador bloqueia a criptografia nativa e o QR não é gerado | Implementação própria de HMAC-SHA1 como reserva, conferida contra o vetor oficial da RFC |
| **Relógio errado no celular** | Celular 2 minutos adiantado gera QR "expirado" | O app corrige pelo horário do servidor e o servidor aceita ±30 s |
| **Mesmo navegador com login da equipe e do aluno** | Ação do aluno registrada na auditoria em nome da dona | Rotas do app do aluno são sempre atribuídas ao aluno (teste de regressão incluído) |
| **Estatísticas do banco depois de carga em massa** | Painel levando 700 ms com só 1 mil alunos (seria segundos com 10 mil) | `ANALYZE` após cargas e na rotina horária: painel caiu para ~30 ms |
| **Banco embutido = uma conexão** | Uma transação dentro de outra trava o servidor inteiro, sem erro | Detector que falha alto em vez de travar; em produção, Postgres gerenciado com pool |
| **Reset com o servidor ligado** | Corrompe os arquivos do banco local | O script de reset se recusa a rodar com o servidor no ar |
| **Erro de tela** | Página em branco, recepção parada | Tela de erro com "recarregar" e código para o suporte |
| **Mês corrente no gráfico** | Dezembro aparece como "queda de receita" no dia 1º | Mês em andamento marcado como parcial |

## 6. O que fazer com isso nos próximos 30 dias (complementa a lista do plano)

1. Pedir parceria Wellhub e TotalPass **agora** (prazo é deles).
2. Escolher o provedor de pagamento pelo critério do item 1.1 e abrir conta sandbox.
3. Levar este protótipo à conversa com a dona: ele já mostra painel, ficha do aluno e app do aluno (as três telas da Fase 0) com dados fictícios.
4. Perguntar à dona, além do que o plano já lista: regra de trancamento, carência de inadimplência, se emite nota, como trata menores e atestado, e como funciona a recepção quando a internet cai.
5. Fechar a conta de margem antes de propor o preço do piloto.
