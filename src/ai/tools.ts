import type { ToolDefinition } from '../composables/useChatStream';

export const LOCAL_TASK_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'create_task',
      description: '在用户的 Todolist 中新建一条待办任务。前置要求：用户需明确提供开始时间或截止时间（或明确表示不设时间）。若用户尚未提供起止时间，切勿直接调用此工具，应先主动询问用户的起止时间安排。',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: '待办任务的标题，例如“开发todolist”',
          },
          category: {
            type: 'string',
            description: '任务分类，如“工作”、“开发”、“学习”、“生活”等',
          },
          description: {
            type: 'string',
            description: '任务详情，记录背景、步骤或备注（可选，支持多行纯文本）',
          },
          startTime: {
            type: 'string',
            description: '任务开始时间，本地时间格式 YYYY-MM-DDTHH:mm（选填，若用户未提供请先询问）。用户说“现在/当前时刻”时必须使用系统提示中给出的当前 ISO 时间，不得只填日期或用 00:00 代替未知时分。不允许早于当前时间；用户给出过去时间时必须先说明并询问是否改用未来时间。',
          },
          dueDate: {
            type: 'string',
            description: '任务截止时间，本地时间格式 YYYY-MM-DDTHH:mm（选填，若用户未提供请先询问）。必须包含明确时分，不得只填日期。不允许早于开始时间。',
          },
          gitUrl: {
            type: 'string',
            description: '关联的本地 Git 仓库路径或远程仓库 URL（选填）。用户要求关联代码路径时必须使用此字段，不要写入 description。',
          },
          noTimeConfirmed: {
            type: 'boolean',
            description: '用户是否已明确说明不需要设置时间/不设时间（选填）',
          },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batch_create_tasks',
      description: '在 Todolist 中批量一次性新建多条待办任务。前置要求：任务列表中已包含时间信息，或用户已明确确认无需设置时间。若用户未提供时间，请先向用户询问时间安排。',
      parameters: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array',
            description: '待创建的任务列表',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '任务标题' },
                description: { type: 'string', description: '任务详情，记录背景、步骤或备注（可选）' },
                category: { type: 'string', description: '任务分类' },
                startTime: { type: 'string', description: '开始时间，本地时间 YYYY-MM-DDTHH:mm；用户说“现在/当前时刻”时必须使用系统提示给出的当前 ISO 时间，不得只填日期或用 00:00 代替；不允许早于当前时间' },
                dueDate: { type: 'string', description: '截止时间，本地时间 YYYY-MM-DDTHH:mm，必须包含明确时分；不允许早于开始时间' },
                gitUrl: { type: 'string', description: '关联的本地 Git 仓库路径或远程仓库 URL（选填）' },
              },
              required: ['title'],
            },
          },
          noTimeConfirmed: {
            type: 'boolean',
            description: '用户是否已明确说明不需要设置时间/不设时间（选填）',
          },
        },
        required: ['tasks'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_task',
      description: '修改用户 Todolist 中某项已有任务的标题、详情、分类、开始时间、截止时间或代码路径。',
      parameters: {
        type: 'object',
        properties: {
          taskTitleOrId: {
            type: 'string',
            description: '要修改的目标任务的原标题、关键词或任务 ID',
          },
          newTitle: {
            type: 'string',
            description: '修改后的新标题（选填）',
          },
          newCategory: {
            type: 'string',
            description: '修改后的新分类（选填）',
          },
          newDescription: {
            type: 'string',
            description: '修改后的任务详情；需要清空详情时传空字符串（选填）',
          },
          newGitUrl: {
            type: 'string',
            description: '关联的本地 Git 仓库路径或远程仓库 URL；用户要求关联或修改代码路径时必须使用此字段；需要清除时传空字符串（选填）',
          },
          newStartTime: {
            type: 'string',
            description: '修改后的开始时间 YYYY-MM-DDTHH:mm（选填）',
          },
          newDueDate: {
            type: 'string',
            description: '修改后的截止时间 YYYY-MM-DDTHH:mm（选填）',
          },
        },
        required: ['taskTitleOrId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'complete_task',
      description: '将用户 Todolist 中的某项待办任务标记为已完成。',
      parameters: {
        type: 'object',
        properties: {
          taskTitleOrId: {
            type: 'string',
            description: '要标记完成的任务标题、关键词或任务 ID',
          },
        },
        required: ['taskTitleOrId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reopen_task',
      description: '重新打开/激活某项已完成的任务，将其状态恢复为未完成待办。当用户说“重新做xx”、“把xx重新标记为未完成”时调用。',
      parameters: {
        type: 'object',
        properties: {
          taskTitleOrId: {
            type: 'string',
            description: '要重新激活的任务标题、关键词或任务 ID',
          },
        },
        required: ['taskTitleOrId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_task',
      description: '从用户的 Todolist 中删除某项待办任务。',
      parameters: {
        type: 'object',
        properties: {
          taskTitleOrId: {
            type: 'string',
            description: '要删除的任务标题、关键词或任务 ID',
          },
        },
        required: ['taskTitleOrId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clear_completed_tasks',
      description: '清空/删除用户的全部已完成历史任务。当用户要求“清空已完成”、“删除所有做完的任务”时调用。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'restore_last_deleted',
      description: '撤销最近一次的删除操作，恢复刚被删除的任务。当用户说“撤销刚才的删除”、“恢复刚才删掉的任务”、“撤回”时调用。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_tasks',
      description: '灵活查询与检索用户的任务列表。支持按时间范围（today/tomorrow/this_week/last_7_days/this_month/all/具体日期）、状态（pending/completed/all）、分类或关键词综合筛选。',
      parameters: {
        type: 'object',
        properties: {
          dateRange: {
            type: 'string',
            description: '日期范围：today(今天) / tomorrow(明天) / this_week(本周) / last_7_days(近7天) / this_month(本月) / all(全部) / YYYY-MM-DD(指定日期)，选填',
          },
          status: {
            type: 'string',
            description: '任务状态：pending(待办未完成) / completed(已完成) / all(全部)，选填，默认 all',
          },
          category: {
            type: 'string',
            description: '分类过滤（如 工作 / 生活 / 学习 等），选填',
          },
          keyword: {
            type: 'string',
            description: '任务标题或详情搜索关键词，选填',
          },
          limit: {
            type: 'number',
            description: '最多返回的任务数量（默认 30，最大 50），防止结果过多超出上下文',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_today_tasks',
      description: '快速查询用户在当前 Todolist 中的今日任务列表详情、完成率，以及各任务配置的代码路径在今天的 Git 提交记录。当用户询问今天做了什么、今日工作或生成日报时优先调用。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_period_summary',
      description: '一次性汇总指定时间段（如本周 this_week、近7天 last_7_days、本月 this_month 或自定义 startDate~endDate）的任务完成情况及各关联代码路径的 Git 提交日志。当用户要求生成周报、阶段复盘或总结最近几天工作时优先调用。',
      parameters: {
        type: 'object',
        properties: {
          range: {
            type: 'string',
            description: '预设时间段：this_week(本周，默认) / last_7_days(近7天) / this_month(本月)',
          },
          startDate: {
            type: 'string',
            description: '自定义开始日期 YYYY-MM-DD（选填，优先于 range）',
          },
          endDate: {
            type: 'string',
            description: '自定义结束日期 YYYY-MM-DD（选填，优先于 range）',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_task_commits',
      description: '查询某个任务关联的代码路径在指定日期或日期区间（默认今天）的 Git 提交记录。支持单日（today/yesterday/YYYY-MM-DD）或区间（this_week/last_7_days 或 startDate~endDate）。',
      parameters: {
        type: 'object',
        properties: {
          taskTitleOrId: {
            type: 'string',
            description: '任务标题、关键词或 ID（未提供 repoPath 时必填，用于读取该任务配置的代码路径）',
          },
          repoPath: {
            type: 'string',
            description: '本地仓库目录或 Git 网页地址（选填，提供时优先于任务配置）',
          },
          date: {
            type: 'string',
            description: '查询日期或快捷周期：today(今天) / yesterday(昨天) / this_week(本周) / last_7_days(近7天) / YYYY-MM-DD，默认 today',
          },
          startDate: {
            type: 'string',
            description: '区间开始日期 YYYY-MM-DD（选填）',
          },
          endDate: {
            type: 'string',
            description: '区间结束日期 YYYY-MM-DD（选填）',
          },
        },
      },
    },
  },
];

export const LOCAL_NOTE_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'query_notes',
      description: '查询用户的独立便笺（桌面便笺与主界面便笺共用），支持按关键词、是否置顶、是否已转为待办筛选。当用户询问自己记过什么便笺、要整理便笺或将便笺拆成待办时调用。',
      parameters: {
        type: 'object',
        properties: {
          keyword: {
            type: 'string',
            description: '按便笺标题或正文搜索的关键词（选填）',
          },
          pinnedOnly: {
            type: 'boolean',
            description: '是否仅返回置顶便笺（选填）',
          },
          unconvertedOnly: {
            type: 'boolean',
            description: '是否仅返回尚未转为待办的便笺（选填）',
          },
          limit: {
            type: 'number',
            description: '最多返回的便笺数量（默认 20，最大 50）',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_note',
      description: '在用户的独立便笺中新建一条自由记录（同步显示在主界面便笺和桌面悬浮便笺）。',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: '便笺标题',
          },
          content: {
            type: 'string',
            description: '便笺正文内容（支持多行纯文本）',
          },
          color: {
            type: 'string',
            description: '便笺纸张配色：green / pink / blue / amber（选填）',
          },
          pinned: {
            type: 'boolean',
            description: '是否置顶（选填，默认 false）',
          },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_note',
      description: '修改用户已有便笺的标题、正文内容、配色或置顶状态。',
      parameters: {
        type: 'object',
        properties: {
          noteTitleOrId: {
            type: 'string',
            description: '要修改的便笺标题、关键词或 ID',
          },
          newTitle: {
            type: 'string',
            description: '新标题（选填）',
          },
          newContent: {
            type: 'string',
            description: '新正文内容（选填）',
          },
          newColor: {
            type: 'string',
            description: '新配色：green / pink / blue / amber（选填）',
          },
          pinned: {
            type: 'boolean',
            description: '是否置顶（选填）',
          },
        },
        required: ['noteTitleOrId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'convert_note_to_todo',
      description: '将用户指定的一条独立便笺一键转为待办任务，并保留双向关联。',
      parameters: {
        type: 'object',
        properties: {
          noteTitleOrId: {
            type: 'string',
            description: '要转为待办的便笺标题、关键词或 ID',
          },
        },
        required: ['noteTitleOrId'],
      },
    },
  },
];

export const WEB_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: '在互联网上搜索最新资讯、实时天气、新闻热点或外部实时事实。当你需要了解最新的事实数据时调用此工具。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '提纯后的核心搜索关键词短语，去除“今天有什么”、“请帮我查”等口语化停用词',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_webpage',
      description: '深入阅读某一个具体网页链接的完整正文内容。当搜索结果摘要不够详尽或需要获取文章深层细节时调用。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '网页完整链接 URL（通常来自 web_search 返回的 link 字段）',
          },
        },
        required: ['url'],
      },
    },
  },
];

export function getActiveTools(webSearchEnabled: boolean): ToolDefinition[] {
  const local = [...LOCAL_TASK_TOOLS, ...LOCAL_NOTE_TOOLS];
  return webSearchEnabled ? [...local, ...WEB_TOOLS] : local;
}
