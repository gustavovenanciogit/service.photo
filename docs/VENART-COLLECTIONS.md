# Venart Collections: proposta e plano

Plataforma de álbuns digitais da Venart: criar, guardar e apresentar cada trabalho como uma história.

**Situação (29/12/2026):** proposta aguardando aprovação. Nenhuma função foi implementada ainda.

> Este arquivo está aqui só durante o planejamento. Ele muda para o repositório próprio do Venart Collections assim que for criado.

## Resumo da recomendação

1. **Site independente**, sem ligação com o site atual da Venart: código, endereço, login, clientes, banco e arquivos próprios.
2. **React + TypeScript em todo o site**, com servidor, banco e arquivos na Cloudflare (Workers, D1 e R2). Cerca de R$ 95/mês com 50 mil fotos, contra cerca de R$ 464/mês com Vercel + Supabase.
3. **Celular em primeiro lugar**, como aplicativo instalável (PWA). O cliente chega pelo WhatsApp; computador e tablet vêm depois.
4. **Foco em álbuns personalizados para clientes.** Sem loja, agenda, propostas ou tabela de preços.
5. **Entrega em 8 fases.** O álbum no celular vem antes do editor visual.

---

## 1. Arquitetura proposta

### O que significa ser independente

| Item | No Venart Collections |
|---|---|
| Código | Repositório próprio e privado |
| Publicação | Projeto próprio; atualizar ou derrubar um site não afeta o outro |
| Endereço | Domínio próprio, ou subdomínio, à sua escolha |
| Login | Usuário, senha e segundo fator próprios |
| Clientes | Cadastro próprio, começando vazio; nada é copiado nem sincronizado |
| Fotos e banco | Armazenamento e banco exclusivos |

**Único ponto em comum possível:** a conta da Cloudflare. Usar a mesma mantém uma só mensalidade do plano Workers, com projetos separados dentro dela. Uma conta separada também funciona e custa mais US$ 5 por mês, se a atual já for paga.

### Análise das tecnologias sugeridas

| Tecnologia | Decisão | Motivo |
|---|---|---|
| React, TypeScript | **Usar** em todo o site | O editor pede estado complexo, e a prévia e o álbum publicado usam exatamente os mesmos componentes |
| Tailwind CSS | **Usar** | Rápido para manter o visual consistente |
| Framer Motion (hoje Motion) | **Usar** no álbum | Transições e parallax; as animações simples ficam em CSS |
| S3 compatível | **Usar** (Cloudflare R2) | Não cobra pelo tráfego de download, que é o maior custo de quem entrega fotos |
| CDN | **Usar** (Cloudflare) | Já incluída |
| Next.js | **Viável, mas não recomendo** | O forte dele é página pública otimizada para o Google, e aqui os álbuns são privados. React com Vite roda direto na Cloudflare, com menos peças para manter |
| PostgreSQL / Supabase | **Viável, mas não recomendo agora** | Traz login e isolamento prontos, por mais US$ 25 (R$ 141) por mês. O D1 atende este volume sem essa mensalidade |

**O que se perde sem o Supabase:** o PostgreSQL pode barrar no próprio banco a leitura de dados de outro cliente. No D1 essa barreira fica no servidor. Por isso todo acesso a álbum passará por **um único ponto de verificação**, com testes automáticos que tentam invadir álbuns alheios a cada alteração.

**Quando rever:** vários fotógrafos usando a plataforma como produto, ou banco perto de 10 GB (o limite por banco D1 no plano pago).

### Como as peças se conectam

```
Navegador do fotógrafo                    Navegador do cliente
  editor, envio em partes,                  álbum, música, seleção
  gera miniaturas e marca d'água                    │
            │                                       │
            └──────────────► Worker ◄───────────────┘
                    verifica quem é e o que pode ver
                       │                    │
                    D1 (dados)       R2 (arquivos privados)
                                     originais/  somente download autorizado
                                     web/        480, 1280 e 2560 px
                                     musicas/  contratos/  videos/
```

- **Originais separados das versões web.** O original nunca é alterado nem usado na navegação.
- **Versões web geradas no navegador, durante o envio**, sem depender de um servidor de imagens. Não tem custo por foto; em troca, a aba precisa ficar aberta.
- **Envio em partes**, com retomada no ponto em que parou, mesmo depois de fechar o navegador (você seleciona a mesma pasta de novo). Partes incompletas expiram em 7 dias no R2.
- **Duplicadas** identificadas pelo conteúdo do arquivo, não só pelo nome.
- **Galerias grandes** em páginas, desenhando só o que está perto da tela.
- **Álbum salvo como documento de blocos versionado**, independente da tela. É o que permite, no futuro, abrir o mesmo álbum no aplicativo e no Photoart.

### Formatos aceitos

- **Fotos:** JPEG exportado do Lightroom. RAW (ARW) fica fora: ocupa muito e o cliente não abre.
- **Vídeos:** MP4 em H.264, exportado em 1080p. O servidor não converte vídeo. Conversão automática exigiria o Cloudflare Stream (US$ 5 por mil minutos guardados e US$ 1 por mil minutos assistidos).
- **Músicas:** MP3, WAV e M4A. WAV é pesado no celular do cliente; o painel vai recomendar MP3 ou M4A.

---

## Celular e PWA

### Como o cliente chega e o que ele vê

1. **Link no WhatsApp:** abre direto na capa, sem exigir instalação nem cadastro.
2. **Depois da primeira visita ao álbum:** convite discreto para guardar na tela inicial, com as instruções certas para o aparelho.
3. **Aplicativo instalado:** abre em **Meus Álbuns**, sem a barra do navegador, com ícone e tela de abertura da Venart.

### Limites do iPhone que definem o projeto

| Limite | Como resolvemos |
|---|---|
| O app instalado **não compartilha o login com o Safari** | Na instalação, o cliente recebe um código curto para entrar uma vez no app |
| Links do WhatsApp podem abrir no Safari, e não no app instalado | O álbum funciona completo nos dois lugares; nada depende da instalação |
| Não há botão de instalar no iPhone | Guia ilustrado: Compartilhar, Adicionar à Tela de Início |
| Um site **não grava sozinho no app Fotos** | Abrimos o menu de compartilhar do iPhone. Há relatos de versões do iOS sem "Salvar imagem" nesse menu; nesse caso, o caminho é tocar e segurar a foto, ou salvar em Arquivos |
| Tela cheia para fotos é limitada no Safari do iPhone, e o site não trava a rotação | O visual ocupa todo o espaço disponível; no app instalado a barra some. A tela acompanha a rotação |
| Trocas suaves de música exigem um sistema de áudio que o modo silencioso pode calar | Pedimos ao sistema o modo de reprodução de mídia; precisa ser confirmado em aparelhos reais |
| No Safari, dados de sites sem uso por 7 dias podem ser apagados | Salvar offline é oferecido como recurso do app instalado, que tem contagem própria, e nunca como cópia permanente |

No **Android** com Chrome, a instalação tem botão próprio e o download vai direto para o aparelho.

### Offline

- O cliente escolhe quais álbuns salvar e vê antes quanto vão ocupar.
- Guarda as versões web, não os originais. Um álbum de 248 fotos deve ocupar de **60 a 175 MB**, conforme a qualidade (estimativa a confirmar com fotos reais).
- Cada álbum mostra seu estado: só online, salvando, disponível offline, incompleto ou atualização disponível.
- Aviso fixo na tela: *"O sistema do celular pode remover estes arquivos. Para guardar de vez, baixe as fotos."*
- **Prazo e revogação:** o app verifica a permissão quando há internet e apaga o álbum vencido. Sem internet, ele respeita a data de validade salva, mas uma revogação feita por você só chega quando o aparelho reconectar.

### Downloads

| Modalidade | Como funciona |
|---|---|
| Foto individual | Original ou versão para redes sociais |
| Favoritas | No celular, em pequenos grupos pelo menu de compartilhar; ou em ZIP |
| Álbum completo | ZIP em partes de até 2 GB, com o tamanho informado antes. Recomendado no Wi-Fi |
| PDF | Montado no seu computador ao publicar e guardado pronto |
| MP4 cinematográfico | Gerado no seu computador, pelo Chrome, em 1080p vertical ou horizontal, com a trilha do álbum |
| Offline no app | Conforme a seção acima |

**Por que PDF e MP4 saem do seu computador:** criar vídeo no celular do cliente gastaria bateria e travaria em aparelhos intermediários, e o servidor escolhido não processa vídeo. Gerar uma vez, na publicação, não tem custo por vídeo. A **licença da música precisa permitir** a distribuição dentro de um vídeo, não só tocar no site.

### Desempenho e consumo

| Modo | Fotos | Pré-carregamento |
|---|---|---|
| Econômico | Até 1280 px | Só a próxima |
| Automático (padrão) | Conforme a tela | As 2 próximas e a anterior |
| Máximo | Até 2560 px | As 3 próximas |

O modo automático passa a econômico quando o aparelho informa economia de dados. O iPhone não dá essa informação ao site, então lá a escolha é manual.

**Metas em celular intermediário no 4G:** capa visível em até 2,5 s, resposta ao toque em até 200 ms e rolagem sem travar com 2.000 fotos.

### Testes em aparelhos reais

Este ambiente só simula o Chrome em tamanho de celular. **iPhone e Android reais dependem de você**, com um roteiro curto por fase: música com o modo silencioso ligado, gestos, rotação, ligação no meio do álbum, download, modo avião e volta da internet. Mínimo: um iPhone e um Android intermediário.

---

## 2. Estrutura de páginas

### Fotógrafo: `/estudio`

| Página | Conteúdo |
|---|---|
| Dashboard | Os 8 indicadores pedidos, entregas pendentes e atividade recente |
| Clientes | Nome, e-mail, telefone, serviço, evento, contratos, álbuns, observações, status |
| Contratos | PDFs, valor, pacote e limite de fotos contratado |
| Álbuns | Lista por status: em desenvolvimento, publicado, expirado, arquivado |
| Editor de álbuns | Blocos, propriedades, prévia por aparelho e histórico |
| Templates | Os 8 modelos iniciais e os seus |
| Biblioteca de mídias | Todas as fotos e vídeos, com busca, filtros e envio |
| Biblioteca de músicas | Faixas, origem e licença de cada uma |
| Armazenamento | Uso por cliente e álbum, custo estimado, limpeza |
| Estatísticas | Por álbum e geral |
| Configurações | Marca, padrões de acesso, marca d'água, segurança, retenção |

### Cliente

| Endereço | Conteúdo |
|---|---|
| `/album/ana-e-pedro` | Entrada (com senha ou convite, se houver), capa e experiência |
| `/album/ana-e-pedro/fotos` | Todas as fotos, favoritas e downloads |
| `/album/ana-e-pedro/selecao` | Escolha das fotos, contador do pacote e confirmação |
| `/convite/<código>` | Entrada individual por convite |
| `/meus-albuns` | Tela inicial do app: álbuns recebidos, favoritos, estado offline |
| `/meus-albuns/aparelho` | Espaço usado, remover álbuns salvos, qualidade das fotos |

O álbum fica fora do Google. Um álbum privado não revela nome nem capa antes da senha, nem na prévia do link no WhatsApp.

---

## 3. Modelo de banco de dados

Banco novo e exclusivo, começando vazio.

| Grupo | Tabelas novas | Guarda |
|---|---|---|
| Acesso do fotógrafo | `admin_users`, `admin_sessions`, `audit_log` | Senha protegida, segundo fator, aparelhos conectados, quem fez o quê |
| Clientes | `clients` | Contato, serviço, data do evento, observações internas, status da entrega |
| Contratos | `contracts` | Cliente, PDF, serviço, valor, limite de fotos, datas |
| Configurações | `settings`, `watermarks` | Marca, padrões e modelos de marca d'água |
| Mídia | `media`, `uploads` | Arquivo, dimensões, data da foto, assinatura do conteúdo, versões prontas, partes já enviadas |
| Álbum | `albums`, `album_media`, `album_revisions` | Endereço, permissões, prazo, tema, ordem das fotos, documento de blocos e histórico |
| Criação | `album_templates`, `tracks` | Modelos; músicas com origem e licença |
| Acesso do cliente | `client_accounts`, `client_sessions`, `login_codes`, `album_invites`, `album_sessions` | Conta sem senha, códigos de entrada, convites, validade e revogação |
| Exportações | `album_exports` | PDF, MP4 e ZIP prontos, tamanho e versão do álbum |
| Interação | `album_favorites`, `favorites`, `selections`, `selection_items`, `comments` | Favoritas, seleção confirmada, pedidos de alteração |
| Medição | `album_stats_daily`, `album_activity` | Totais por dia e atividades relevantes, sem endereço IP |

Relações principais:

```
clients 1──N contracts        albums 1──N album_media N──1 media
clients 1──N albums           albums 1──N album_revisions
albums  1──N album_invites    albums 1──N selections 1──N selection_items
```

- **Rascunho e publicado são revisões diferentes.** Você edita sem o cliente ver o álbum pela metade.
- **A mesma foto pode estar em vários álbuns** ocupando espaço uma vez só.
- **Uma seleção confirmada não muda.** Um pedido de alteração abre uma nova rodada e preserva a anterior.

---

## 4. Fluxo do fotógrafo

1. Cadastra o cliente e anexa o contrato.
2. Cria o álbum e escolhe um template.
3. Arrasta a pasta exportada do Lightroom. Pode começar a editar enquanto o envio continua.
4. Monta a história: capa, capítulos, fotos, textos e música. Tudo é salvo sozinho.
5. Confere a prévia em iPhone, Android, celular na horizontal, iPad, tablet Android e computador.
6. Define endereço, senha ou convite, prazo e permissões.
7. Publica e copia a mensagem pronta para o WhatsApp.
8. Acompanha acessos, seleção e downloads. Marca a entrega como concluída.

**Seleção para o Lightroom:** o painel exporta os nomes dos arquivos separados por vírgula, para colar no filtro de texto da Biblioteca (campo "Nome do arquivo", regra "Contém"), e também em CSV.

### Como o editor organiza os blocos

Os blocos usam uma **grade de 12 colunas**, com arrastar, redimensionar, sobrepor e margens. Não é uma tela livre como o Photoshop: posição livre em pixels quebraria no celular, onde a maioria dos clientes deve abrir. **O celular vertical é a base do editor.** Celular na horizontal, tablet e computador herdam dele, e cada um aceita ajuste próprio de enquadramento, tipografia, posição e visibilidade. iPhone e Android dividem o mesmo ajuste, porque a diferença entre eles é de moldura e áreas seguras; a prévia mostra os dois.

A **capa terá enquadramento separado** para computador e celular. Na demonstração, uma foto vertical em tela larga cortava a cabeça das pessoas sem esse ajuste.

---

## 5. Fluxo do cliente

1. Abre o link e, se houver, informa a senha ou entra pelo convite.
2. A capa ocupa a tela; título e mensagem surgem em sequência.
3. Toca em **Iniciar experiência**. Esse toque é o que autoriza o navegador a tocar a música.
4. As fotos se revelam conforme ele rola. O capítulo muda e a música faz a transição.
5. Encerra com o agradecimento e a sua assinatura.
6. Segue para todas as fotos: favoritar, selecionar, comentar, baixar ou compartilhar, conforme você permitir.

Sempre disponíveis: pausar a música, pular a abertura, usar só o teclado e respeitar o ajuste "reduzir movimento" do aparelho.

---

## 6. Identidade visual

**Base:** a tela "Meus álbuns" enviada por Gustavo em 29/12/2026.

| Elemento | Definição |
|---|---|
| Fundo da biblioteca e do estúdio | Marfim `#F7F3EB` |
| Barras, botões e álbum | Verde profundo `#071A12` |
| Destaque | Verde claro `#A5DC6C`, só em estado ativo e detalhes |
| Títulos | **Source Serif 4**, serifada forte |
| Textos | **Hanken Grotesk** |
| Navegação no celular | Barra inferior fixa: Início, Álbuns, Clientes e Mais no estúdio; Álbuns e Favoritos para o cliente |
| Cartões | Capa grande, cantos suaves, duas ações |
| Movimento | 1 a 1,6 s, desaceleração suave |

O logotipo da demonstração é provisório. Envie o arquivo oficial em SVG ou PNG.

| Template | Fundo | Composição |
|---|---|---|
| Cinematic | Escuro | Tela cheia, zoom lento |
| Editorial | Branco | Assimétrica, textos em colunas |
| Minimalist | Branco | Uma foto por vez, muito respiro |
| Wedding | Marfim | Pares, itálicos, transições lentas |
| Sports | Verde ou preto | Cortes secos, títulos enormes |
| Family | Tons naturais | Colagens, ritmo leve |
| Luxury | Grafite e pedra | Linhas finas, pouco texto |
| Storytelling | Variável | Capítulos com abertura própria |

---

## 7. Custos operacionais

**Premissas:** 16 MB por foto (15 MB do original e 1 MB das versões web), dólar a R$ 5,64 (23/12/2026), sem impostos nem IOF. "Tráfego" é quanto os clientes baixam por mês.

| | 10 mil fotos | 50 mil fotos | 200 mil fotos |
|---|---|---|---|
| Espaço | 160 GB | 800 GB | 3,2 TB |
| Tráfego considerado | 100 GB/mês | 500 GB/mês | 2 TB/mês |
| **A. Cloudflare (recomendada)** | **US$ 7,25 · R$ 41** | **US$ 16,85 · R$ 95** | **US$ 52,85 · R$ 298** |
| B. A, com álbuns antigos em armazenamento frio | US$ 6,50 · R$ 37 | US$ 13,10 · R$ 74 | US$ 37,85 · R$ 213 |
| C. Vercel + Supabase | US$ 46,26 · R$ 261 | US$ 82,20 · R$ 464 | US$ 267,60 · R$ 1.509 |
| D. Workers + Amazon S3 (EUA) | US$ 17,68 · R$ 100 | US$ 68,40 · R$ 386 | US$ 258,60 · R$ 1.459 |
| *Opcional:* cópia de segurança dos originais no Backblaze B2 | + R$ 6 | + R$ 29 | + R$ 118 |

- **A** inclui US$ 5 do plano Workers pago, cobrado uma vez por conta.
- **B** mostra o piso, com todos os originais no armazenamento frio. Ele cobra US$ 0,01 por GB lido, então serve para álbuns que já esfriaram.
- **D** usa preço dos EUA. São Paulo tende a ser mais caro; não consegui confirmar o valor.
- **Fora da tabela:** operações do R2 (1 milhão de gravações e 10 milhões de leituras grátis por mês), domínio `.com.br` (cerca de R$ 40/ano) e e-mails (Resend, grátis até 3.000/mês e 100/dia).
- Os preços vieram de busca em 29/12/2026, porque as páginas oficiais não abriram neste ambiente. **Confira na calculadora da Cloudflare antes de contratar.**

**O que mais pesa é o tempo de guarda.** Apagar ou esfriar álbuns depois do prazo contratado reduz mais a conta do que trocar de fornecedor.

---

## 8. Fases

Uma fase só termina com dados persistidos de verdade e testes de segurança, desempenho e responsividade aprovados.

| Fase | Entrega | Pronta quando |
|---|---|---|
| **1. Base e clientes** | Site novo no ar, visual do estúdio no celular, login com segundo fator, registro de atividades, clientes, contratos em PDF | Você entra com o segundo fator e abre um contrato pelo celular; sem login, ninguém abre |
| **2. Fotos** | Biblioteca, envio em partes com retomada, duplicadas, versões para cada tela, busca, uso do espaço | 2.000 fotos enviadas com uma interrupção no meio, sem perda nem repetição |
| **3. Álbum no celular** | Criar e publicar álbum com capítulos e modelo pronto; link, senha, convite e prazo; capa, revelações, gestos, zoom, música, apresentação; download individual | Um cliente abre pelo WhatsApp e percorre o álbum no iPhone e no Android; os testes de invasão falham |
| **4. Editor visual** | Todos os blocos, ajuste por tela, 6 prévias, salvamento, histórico, 8 templates e os seus | Um álbum real é montado do início ao fim e volta a uma versão anterior |
| **5. Aplicativo do cliente** | Instalação, conta do cliente, Meus Álbuns, offline, gestão do espaço, economia de dados | Um álbum salvo abre em modo avião nos dois sistemas e some ao ser removido |
| **6. Downloads** | Favoritas, ZIP em partes, PDF, MP4 cinematográfico, tamanhos estimados | Cada modalidade é salva e aberta fora da plataforma nos dois sistemas |
| **7. Seleção** | Seleção com limite, comentários, marca d'água, exportação para o Lightroom | Um cliente real seleciona e confirma sem ajuda |
| **8. Operação** | Estatísticas, retenção e exclusão, cópia de segurança com teste de restauração, avisos por e-mail | Uma restauração completa é feita e um cliente é excluído sem deixar arquivos |

**Primeiro uso com cliente:** ao fim da fase 3 já dá para entregar um álbum real, com download individual das fotos.

### Segurança e LGPD

- **Links de foto temporários e assinados**, emitidos só depois da verificação de acesso. Trocar um código na URL não abre outra foto.
- **Um link temporário copiado funciona até vencer**, normalmente em minutos. E quem vê uma foto na tela sempre pode capturá-la; marca d'água e resolução reduzida diminuem o prejuízo, não impedem.
- **Senhas de álbum** guardadas de forma irreversível, com limite de tentativas.
- **GPS removido da cópia entregue**, sem alterar o original.
- **Crianças:** álbuns privados por padrão, com aviso antes de tornar público.
- **Estatísticas sem IP** e sem rastreadores de terceiros.
- **Banco recuperável** a qualquer ponto dos últimos 30 dias (recurso do D1 pago). Isso não cobre as fotos; para elas existe a cópia opcional no Backblaze.
- **Prazos de guarda e o texto de privacidade** precisam da sua decisão e, de preferência, de revisão jurídica.

### Preparado para depois

| Recurso | O que já fica pronto |
|---|---|
| Aplicativos iOS e Android | Regras no servidor, acessadas por API; álbum independente da tela. **Capacitor é o primeiro passo indicado:** reaproveita a interface em React e acrescenta armazenamento mais estável e gravação no app Fotos. React Native só se a fluidez não bastar, porque exige refazer as telas |
| Photoart | API com chave própria para criar álbum, enviar fotos e ler a seleção |
| Vendas e cupons | Fotos e seleções têm código próprio, prontos para virar itens de um pedido |
| Reconhecimento facial | Dados de rosto ficariam em tabela separada e apagável; exige autorização por álbum |
| Organização e criação com IA | Blocos em formato estruturado, que uma IA consegue propor e você edita |

---

## Decisões pendentes

- [x] **Independência:** site à parte, sem ligação com o atual (29/12/2026).
- [ ] **Repositório:** criar `venart-collections`, privado.
- [ ] **Tecnologia:** React + Cloudflare, como recomendado?
- [ ] **Domínio:** qual endereço? Exemplos: `venartcollections.com.br`, `collections.venart.com.br` ou `venart.com.br/album/...`. Este último ocupa o domínio principal da marca. Não verifiquei a disponibilidade. Dá para começar com um endereço provisório, mas defina antes da fase 5: trocar de domínio depois obriga os clientes a reinstalar o app e salvar os álbuns de novo.
- [x] **Estilo:** definido pela tela enviada em 29/12/2026.
- [ ] **Logotipo:** arquivo oficial do Venart Collections.
- [ ] **Aparelhos de teste:** quais modelos de iPhone e Android você tem?
- [ ] **Entrada do cliente no app:** código por e-mail (depende do domínio) ou enviado por você no WhatsApp?
- [ ] **Guarda:** por quanto tempo os originais ficam disponíveis depois da entrega? *Sugestão: 12 meses, com aviso antes de apagar.*
- [ ] **Exportação:** qual o tamanho médio dos seus JPEGs? Os custos supõem 15 MB.
