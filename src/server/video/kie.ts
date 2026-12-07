// Kie.ai Kling Motion Control API。
// 提交后保存 taskId，轮询 recordInfo 获取终态和 resultJson。
import { site } from '#/config/site'
import { cleanSecret } from '../util'
import type { VideoProvider, VideoStatus } from './types'
import { VideoProviderError } from './types'

const CREATE = 'https://api.kie.ai/api/v1/jobs/createTask'
const RECORD = 'https://api.kie.ai/api/v1/jobs/recordInfo'
const MODEL = 'kling-2.6/motion-control'

interface KieEnvelope<T> {
  code?: number
  msg?: string
  data?: T | null
}

interface KieTask {
  taskId?: string
  state?: string
  resultJson?: string | null
  failCode?: string | null
  failMsg?: string | null
}

export function createKieProvider(env: Env): VideoProvider {
  const key = cleanSecret(env.KIE_API_KEY)
  const headers = () => {
    if (!key) throw new VideoProviderError('provider_not_configured', 'KIE_API_KEY missing', false)
    return { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
  }

  return {
    id: 'kie',
    async submit(input) {
      const response = await fetch(CREATE, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          model: MODEL,
          input: {
            input_urls: [...input.imageUrls],
            video_urls: [input.sourceVideoUrl],
            mode: '720p',
            character_orientation: 'video',
          },
        }),
        signal: AbortSignal.timeout(25_000),
      })
      const body = (await response.json().catch(() => null)) as KieEnvelope<KieTask> | null
      if (!response.ok || body?.code !== 200 || !body.data?.taskId) {
        throw new VideoProviderError(
          `kie_submit_${response.status}`,
          `kie submit failed: ${JSON.stringify(body?.msg ?? body).slice(0, 300)}`,
          isRetryableStatus(response.status),
        )
      }
      return { requestId: body.data.taskId, meta: {} }
    },

    async status(requestId): Promise<VideoStatus> {
      const url = new URL(RECORD)
      url.searchParams.set('taskId', requestId)
      const response = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(25_000) })
      const body = (await response.json().catch(() => null)) as KieEnvelope<KieTask> | null
      if (!response.ok || body?.code !== 200 || !body.data) {
        throw new VideoProviderError(
          `kie_status_${response.status}`,
          `kie status failed: ${JSON.stringify(body?.msg ?? body).slice(0, 300)}`,
          isRetryableStatus(response.status),
        )
      }

      const task = body.data
      if (task.state === 'success') {
        const result = parseResult(task.resultJson)
        const url = result?.resultUrls?.[0]
        if (!url) return { state: 'failed', code: 'kie_no_video', message: 'kie result has no video url' }
        return { state: 'completed', output: { url } }
      }
      if (task.state === 'fail') {
        return {
          state: 'failed',
          code: `kie_${task.failCode ?? 'failed'}`,
          message: (task.failMsg ?? 'kie task failed').slice(0, 500),
          retryable: false,
        }
      }
      return { state: 'pending' }
    },

    costCents: kieCostCents,
  }
}

// Kie 的任务详情不返回可直接换算的金额，沿用现有 Motion Control 估算单价。
export function kieCostCents(durationSeconds: number, _styleId: string) {
  return Math.round(durationSeconds * site.video.yir.costCentsPerSecond)
}

function parseResult(resultJson: string | null | undefined) {
  if (!resultJson) return null
  try {
    return JSON.parse(resultJson) as { resultUrls?: string[] }
  } catch {
    return null
  }
}

function isRetryableStatus(status: number) {
  return status === 408 || status === 429 || status >= 500
}
