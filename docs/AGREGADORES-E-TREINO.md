# Wellhub, TotalPass e treino validado: como funciona e como vender

## 1. Integração com Wellhub e TotalPass

### Como o Wellhub funciona (documentação pública de parceiros)

1. O usuário faz check-in no app do Wellhub, na academia.
2. O Wellhub avisa o sistema da academia por **webhook** (evento `checkin`).
3. O sistema **valida a entrada** na Access Control API (`/access/v1/validate`, com token e `X-Gym-Id`). É essa validação que gera o repasse para a academia.
4. A validação precisa acontecer em até **20 minutos**. Sem ela, a visita não é paga.

Sem integração, a recepção valida manualmente no portal do parceiro, um por um. É aí que se perde dinheiro: fila na recepção, esquecimento, internet caindo.

### TotalPass

Não há API pública. O check-in é feito no app (por geolocalização, uma vez por dia) e a recepção confirma num login próprio. A TotalPass diz integrar com sistemas como Evo, Pacto e Tecnofit, então existe API para parceiros: o acesso é por contato comercial.

### O que já está construído (com agregadores simulados)

| Situação | O que o sistema faz |
|---|---|
| Check-in chega | Valida sozinho em segundos (modo automático) ou põe na fila da recepção com cronômetro de 20 min (modo manual) |
| Webhook repetido | Ignora (a mesma visita nunca conta duas vezes) |
| Segunda visita no mesmo dia | Recusa (regra dos agregadores) |
| Agregador fora do ar | Deixa pendente e tenta de novo a cada minuto |
| Passou de 20 minutos | Marca como expirada e alerta a dona com o valor perdido |
| Visitante frequente | Aparece em "Frequentadores fiéis", com a comparação entre repasse e plano direto |
| Visitante vira aluno | A recepção vincula o cadastro e o histórico de visitas vai junto |

Tudo isso aparece em três lugares: na tela de **Check-in** (fila), em **Wellhub e TotalPass** (painel da dona) e nos alertas da **Visão geral**.

### O que falta para ligar de verdade

1. **Pedir a parceria de software** ao Wellhub e à TotalPass agora. O prazo de homologação é deles, não nosso.
2. Com as credenciais em mãos, implementar o `AggregatorClient` real em `server/domain/aggregators.ts`: o resto do fluxo (fila, novas tentativas, expiração, painel) já existe.
3. Conferir no contrato da dona **quanto cada agregador repassa por visita** (e se há teto mensal por usuário) e cadastrar em "Contas por unidade". Os valores de hoje são estimativas.

## 2. Treino validado por unidade

### O problema que resolve

O instrutor monta a ficha de cabeça. Se o aluno treina em outra unidade da rede, ou se uma máquina quebra, a ficha fica impossível de seguir, e ninguém fica sabendo.

### Como o instrutor monta uma ficha

1. Abre o aluno → **Treinos** → **Nova ficha**.
2. Escolhe a **unidade** (por padrão, a do aluno) e, se quiser, **começa de um modelo** (Iniciante, Hipertrofia A/B/C, Emagrecimento). O modelo é adaptado sozinho: o que a unidade não tem é trocado pelo melhor substituto do mesmo grupo muscular, e cada troca é mostrada.
3. Escolhe os exercícios na **biblioteca**: cada um diz qual aparelho usa e se ele existe naquela unidade.
4. A **conferência** roda enquanto ele monta:
   - **Bloqueia**: profissional sem CREF; exercício cujo aparelho a unidade não tem (com botão "Trocar por…").
   - **Avisa** (precisa marcar "li e assumo"): aparelho em manutenção, exercício repetido, volume alto, aluno sem atestado ou com atestado vencido, menor de 16 anos, observações como "joelho", "lombar", "hipertensão", "gestante".
   - **Informa**: desequilíbrio entre empurrar e puxar, aluno com 60 anos ou mais.
5. Publica. A ficha sai **assinada com nome e CREF** e com **data de revisão** (8 semanas por padrão). Ficha vencida aparece para o aluno e nos alertas da dona.

### Validação profissional

Prescrever treino é atividade do profissional de Educação Física (Lei 9.696/98). Por isso:
- só quem tem **CREF cadastrado** publica ficha (a dona, sem CREF, não publica);
- a gerência marca o CREF como **conferido** depois de checar no site do CREF da região;
- cada publicação vai para a auditoria com o CREF de quem assinou.

Se um dia entrar **IA de treino**, ela entra como *sugestão* dentro deste mesmo editor: passa pela mesma conferência e só vale com a assinatura de um profissional.

### Equipamentos

Cada unidade tem seu inventário (tipo, marca, modelo, quantidade). O instrutor pode marcar **"em manutenção"** pelo celular. Na hora o sistema diz quantas fichas usam aquele aparelho, e essas fichas passam a mostrar o aviso. Em Jordanésia, as esteiras estão cadastradas como **BioWalk**, como você informou. **Confirme com a dona o que é a BioWalk:** se for uma marca de aparelho, basta o cadastro. Se for catraca ou controle de acesso, entra numa integração própria, como a de agregadores.

### Para o aluno

No app, o aluno escolhe **"Hoje em: [unidade]"**. Se for treinar em outra unidade da rede, os exercícios sem aparelho lá aparecem riscados, com a troca indicada pelo instrutor. Tocando no nome do exercício, vê a dica de execução.

## 3. Argumentos de venda (para a conversa com a dona)

**Agregadores: dinheiro que hoje escapa**
- "Quantas visitas de Wellhub e TotalPass vocês deixam de validar por mês?" Visita não validada em 20 minutos não é paga. O sistema valida sozinho e mostra em reais o que foi perdido.
- A recepção para de alternar entre dois portais e o sistema da academia.
- A dona passa a ver quantos alunos vêm de cada agregador, por unidade e por horário, e **quem rende mais pelo agregador do que pagaria no plano** (foco em retenção) ou o contrário (vale convidar para o plano direto).

**Treino: o que o aluno de agregador não tem em lugar nenhum**
- O aluno de agregador pode ganhar **ficha de treino no app da academia**. É o vínculo que faz ele preferir esta academia às outras do mesmo agregador e, um dia, assinar o plano direto. (Hoje isso exige cadastrá-lo como aluno, e o sistema já vincula o histórico de visitas. Um cadastro leve de "visitante com app" é o próximo passo natural.)
- Rede com várias unidades: a ficha **se adapta à unidade** onde o aluno está. Concorrente nenhum faz isso.
- Máquina quebrada vira aviso automático para os instrutores, e não reclamação do aluno.

**Segurança para a dona**
- Toda ficha é **assinada por um profissional com CREF** e tem data de revisão: menos risco jurídico, mais cara de academia séria.
- Tudo auditado: quem montou, quem validou visita, quem marcou manutenção.

**Frase curta para a sócia usar**
> "A gente valida o Wellhub e o TotalPass sozinho para vocês não perderem visita, e o aluno ganha um treino de verdade no celular, montado para os aparelhos da unidade onde ele está."

## Fontes consultadas (01/12/2026)

- Wellhub para desenvolvedores, Access Control API: https://developers.gympass.com/product/access-control-api/1.0/getting-started
- Wellhub, como funcionam os check-ins: https://wellhub.com/pt-br/partner-academy/como-funcionam-os-check-ins/
- Wellhub, métodos de validação de check-in: https://support.gympass.com/hc/en-us/articles/23414021486867-What-are-the-check-in-validation-methods-for-Partners
- TotalPass, check-in por geolocalização: https://totalpass.com/br/blog/sala-de-imprensa/check-in-por-geolocalizacao-aprenda-a-validar-na-academia
- TotalPass para academias e integrações: https://totalpass.com/br/academias-estudios/
