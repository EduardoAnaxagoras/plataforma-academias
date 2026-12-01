# Plataforma de gestão para academias de bairro (MVP local)

Painel web para a equipe (dona, gerente, recepção, instrutor) e app do aluno (PWA), num backend único multi-academia.
Roda **100% local, sem instalar banco**: usa Postgres embutido (PGlite), com dados fictícios já gerados.

> Leia também:
> - [docs/ANALISE-LACUNAS-E-RISCOS.md](docs/ANALISE-LACUNAS-E-RISCOS.md): análise crítica do plano que guiou o que foi construído.
> - [docs/AGREGADORES-E-TREINO.md](docs/AGREGADORES-E-TREINO.md): como funciona a integração com Wellhub/TotalPass, o montador de treino e os argumentos de venda.

## Primeira vez (passo a passo, sem experiência com programação)

1. Instale o **Node.js versão LTS** (22 ou mais nova) em https://nodejs.org. Aceite tudo no instalador.
2. Baixe o projeto. Opção fácil: no GitHub, botão verde **Code → Download ZIP**, e descompacte. Opção recomendada (para receber atualizações): instale o GitHub Desktop e use **Clone repository**.
3. Abra o terminal **dentro da pasta do projeto** (no Windows: clique com o botão direito na pasta → "Abrir no Terminal"; no Mac: arraste a pasta para o ícone do Terminal).
4. Rode os dois comandos abaixo, um de cada vez. O primeiro baixa as dependências e cria o banco com dados fictícios (leva 1 a 2 minutos na primeira vez).

```bash
npm run setup
```

```bash
npm run dev
```

5. Abra no navegador: http://localhost:5173/admin (painel) e http://localhost:5173/app (app do aluno). Para parar, volte ao terminal e aperte **Ctrl + C**.

**Para atualizar depois** (quando o Eduardo publicar novidades): no GitHub Desktop clique em **Fetch/Pull** (ou rode `git pull`), depois `npm install` e `npm run dev`. O banco se atualiza sozinho (migrações), sem perder o que você cadastrou.

**Se algo der errado**

| Mensagem | O que fazer |
|---|---|
| `Unsupported engine` ao instalar | O Node está velho. Instale a versão LTS do passo 1. |
| `O banco local já está aberto por outro processo` | Já tem um servidor rodando (talvez em outra janela). Feche-o com Ctrl + C. |
| `Não foi possível abrir o banco local` | Pare o servidor e rode `npm run db:reset` (recria os dados de demonstração). |
| `Port 5173 is in use` | Outra cópia está aberta. Feche a outra janela do terminal. |

## Rodar

Requisito: Node.js 22.18 ou mais novo (testado no 26).

```bash
npm run setup
```

```bash
npm run dev
```

- Painel da academia: http://localhost:5173/admin
- App do aluno: http://localhost:5173/app (abra com a janela estreita ou no modo celular do navegador)

| Quem | Login | Senha / código |
|---|---|---|
| Dona (tudo) | dona@demo.local | demo1234 |
| Recepção (Cajamar + Jordanésia) | recepcao@demo.local | demo1234 |
| Recepção (Polvilho) | recepcao.polvilho@demo.local | demo1234 |
| Instrutor Cajamar (com CREF) | rafael@demo.local | demo1234 |
| Instrutora Jordanésia (CREF a conferir) | larissa@demo.local | demo1234 |
| Aluna em dia | CPF 529.982.247-25 | o código aparece na tela (modo demo) |
| Aluno inadimplente | CPF 111.444.777-35 | idem |

Outros comandos:

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm start
```
(`npm start` compila o front e serve painel + app + API numa porta só: http://localhost:3333)

Para recriar os dados do zero, **pare o servidor** e rode `npm run db:reset` (o script se recusa a rodar com o servidor ligado, para não corromper o banco).

Para testar o app do aluno no celular, na mesma rede Wi-Fi: `HOST=0.0.0.0 npm start` e abra `http://IP-DO-COMPUTADOR:3333/app`.

## Roteiro de demonstração (10 minutos, para a conversa com a dona)

1. **Painel** (dona): visão geral com receita, inadimplência por unidade, ausências avisadas.
2. **Lotação e escala** → Polvilho: mapa de calor por horário e o alerta "Camila falta quinta: às 19h, ~38 alunos sem instrutor". Este é o diferencial que nenhum concorrente mostra.
3. **Check-in** → busque "carlos pereira": bloqueado por inadimplência, com o valor e a opção de liberar com justificativa (vai para a auditoria).
4. **App do aluno** (aluna em dia): QR que muda a cada 30 s, treino com evolução de carga, pagamento por Pix.
5. No app, pague com **"simular pagamento com webhook perdido"** e mostre a **Conciliação** encontrando e corrigindo a divergência. É a prova de "erro de cobrança: meta zero".
6. **Importar e exportar**: exportação completa em um clique (o argumento contra quem prende os dados).
7. **Montar treino** (entre como larissa@demo.local, abra um aluno de Jordanésia → Treinos → Nova ficha → "Começar de um modelo"): o modelo se adapta sozinho aos aparelhos de Jordanésia, a conferência aponta o que falta e a ficha sai assinada com o CREF.
8. **Wellhub e TotalPass** (como dona): gere visitas simuladas, veja a validação automática, a fila manual de Jordanésia na tela de Check-in e o painel de frequentadores fiéis.

## O que tem

**Painel**: visão geral · check-in da recepção (QR por câmera, leitor USB, código de 6 dígitos ou nome) · alunos (busca sem acento, filtros, rolagem infinita) · ficha do aluno (matrícula, trancar, cancelar, cobranças, recibo, lembrete por WhatsApp, fichas de treino com histórico de carga) · cobranças (atraso, a vencer, pagas, recebimento manual) · lotação × escala com recomendações · equipe e ausências · planos e carência · conciliação com o provedor · importação de planilha com simulação · exportação completa · auditoria.

**App do aluno**: login sem senha (CPF + código) · QR rotativo que funciona offline · situação e próximo vencimento · treino com registro de carga · Pix copia-e-cola · recibos · histórico.

**Treino validado**: biblioteca de 40 exercícios ligados a equipamentos · inventário por unidade (com "em manutenção") · modelos de treino que se adaptam à unidade · conferência automática (equipamento, volume, repetição, atestado, idade, restrições anotadas) · só publica quem tem CREF, e a ficha sai assinada · data de revisão da ficha · aluno escolhe em qual unidade vai treinar e vê as trocas.

**Wellhub e TotalPass**: recebe o check-in do agregador, valida sozinho em segundos (ou deixa na fila da recepção, com o prazo de 20 min correndo), tenta de novo se o agregador cair, alerta visita perdida e mostra repasse estimado e frequentadores fiéis. Provedores simulados até a parceria liberar as APIs reais.

**Acesso por papel**: dona/gerente veem tudo; recepção só as próprias unidades e sem financeiro gerencial; instrutor só alunos e treinos.

## Arquitetura

```
web/                React 19 + Vite. Painel e app do aluno em pacotes separados (o celular do aluno baixa ~100 KB).
server/             Fastify 5 + TypeScript rodando direto no Node (sem etapa de build).
  db/migrations/    Schema versionado (001_base, 002_…). Aplicado sozinho ao subir o servidor.
  db/seed.ts        Dados fictícios (3 unidades, ~1.060 alunos, 10 mil cobranças, 37 mil check-ins).
  domain/           Regras de negócio: cobrança, acesso, pagamentos/webhooks/conciliação.
  routes/           API HTTP.
  test/             46 testes de ponta a ponta das regras críticas.
```

Garantias que estão no código (e testadas):

- **Isolamento entre academias no próprio banco** (RLS + papel sem privilégios). Um `WHERE` esquecido devolve zero linhas, não dados de outra academia.
- **Cobrança sem duplicidade**: chave única por matrícula/competência; webhook e clique duplo idempotentes; webhook atrasado depois da correção manual não conta duas vezes.
- **Pagamentos e auditoria são append-only** para a aplicação (o banco nega `DELETE`/`UPDATE`).
- **Matrícula migrada não gera meses passados em aberto** (`billing_from`).
- **Vencimento dia 31** cai no último dia do mês e volta ao 31.
- **Banco local com trava exclusiva**: dois processos nunca abrem o mesmo banco (isso corromperia os arquivos).
- **Visita de agregador** validada uma vez só, mesmo com webhook repetido, e nunca duas no mesmo dia para o mesmo usuário.
- **Ficha de treino** não publica sem CREF nem com equipamento inexistente na unidade.
- **Proteções**: senha com scrypt, sessão revogável em cookie HttpOnly, limite de tentativas de login, proteção CSRF (mutação só em JSON), código de login com 5 tentativas.

## Do local para produção (o que muda)

| Local (hoje) | Produção |
|---|---|
| PGlite (Postgres embutido, **uma conexão, um processo**) | Postgres gerenciado (Neon, Supabase, RDS) com backup e PITR. Trocar só `server/db/index.ts`; o schema é Postgres padrão. |
| Wellhub/TotalPass simulados | Pedir a parceria de software (Wellhub: Access Control API + webhook de check-in). Implementar `AggregatorClient` em `server/domain/aggregators.ts`. |
| Provedor de pagamento simulado | Implementar `PaymentProvider` (`server/domain/payments.ts`) para o provedor escolhido, com a conta **da academia**. |
| Código de login aparece na tela | Enviar por WhatsApp/SMS/e-mail (`server/routes/auth.ts`, marcado com TODO). |
| Logs no terminal | Log estruturado + alertas (Sentry/Better Stack) na falha da rotina de cobrança e em erros 500. |
| `WEBHOOK_SECRET` de desenvolvimento | Variáveis `NODE_ENV=production`, `WEBHOOK_SECRET`, `DATA_DIR`/URL do banco, HTTPS obrigatório. |
