// 定义会话数据结构
export interface HuiyanQuerySession {
  province: string;
  city?: string;
  page: number;
  awaitingCity: boolean;
}

export interface SessionData {
  tempOrder?: any;
  huiyanQuery?: HuiyanQuerySession;
  /** 查询流程当前编辑的消息 id，保证省市选择/结果/翻页都复用同一条消息 */
  huiyanQueryMsgId?: number;
  /** AI 客服对话历史（最近几条） */
  aiHistory?: { role: 'user' | 'assistant'; content: string }[];
  /** 近期已推荐过的相册编号，避免跨轮次重复发同一批卡片 */
  aiShownAlbums?: { id: string; at: number }[];
}
