# R帧捕获与取消归属

日期：2026-12-04（Asia/Shanghai）；执行者：Codex。

## 1. 范围与触发

修改resources/notebook/r_loop.R、R输入framing、Node取消/probe或保留namespace的测试时使用本契约。SIGINT可能在帧头消费后、正文读完前到达；不能将下一探针头误接到旧正文，也不能靠放宽响应ID或延长取消宽限期掩盖。

## 2. 签名与状态

- read_request()返回NULL（沿原EOF路径）或list(req_id, code, operation)。
- 私有state$current_req为NULL或完整已捕获请求，必须在恢复中断前持有该帧归属。
- interrupted_response(req_id)保持原stdout/stderr为空、error="interrupted"、interrupt_ack=TRUE及同req_id。
- Node保留原pending.request/probe ID匹配、2秒取消宽限、进程树停止/清理证明；本修复不增加公开CLI/MCP接口或私有协议字段。

## 3. 帧与原子性契约

原请求头为req_id、空格、正文byte_count、可选operation及换行，随后精确数量的正文原始字节；operation缺省为execute。保持原编码、长度容错、EOF/错误路径及inspect_namespace等现有行为。

read_request的既有header→body→decode→state$current_req赋值整体位于base::suspendInterrupts作用域。不能仅保护读取RHS，再在恢复中断后才赋缓存。用户run(req)与eval在该作用域之外，继续可中断；原outer handler使用已缓存帧生成同ID响应。原emit(resp)和清空current_req的临界区保持。

Node只接受实际原请求或已排probe的匹配ID。真实错误例中req_id曾变成代码正文Sys.sleep(1)加probe UUID；Node拒绝该消息正确，修复应落在R读取/缓存归属，不能放宽接收器。

## 4. 验证与错误矩阵

| 情形 | 应有结果 |
| --- | --- |
| header已读、body未读时SIGINT | 捕获完整帧并缓存后再处理中断；恢复后字节边界仍对齐 |
| 完整body/cache后、dispatch前SIGINT | 原handler按同req_id确认取消，下一请求仍使用原namespace/child |
| 用户eval中SIGINT | 原可中断行为和输出/异常收集保持 |
| 响应或probe始终无法确认 | 原2秒及owned-process清理回退保持，不能谎称namespace仍在 |
| EOF、无效/空正文 | 沿原读取与错误规则，不借此更改输入限制或执行权限 |
| 新header回归注入Sys.sleep | 该primitive经R_SelectEx会暂开中断，不能据其破坏mask断言生产保护无效 |

## 5. 正常、基本与错误案例

- 正常：取消一帧后，再执行cat(preserved_after_cancel + 1)仍输出42，child对象相同。
- 基本：原fully-decoded回归与空正文/probe处理继续保持，不以新场景替换旧场景。
- 错误：只重新给新child绑定测试钩子，或接受正文+UUID拼成的ID；这会掩盖原进程已丢失。
- 错误：将用户eval放入mask，或延长宽限/删除50轮、放松namespace断言。

## 6. 必要测试与证据

- kernel-executor.test.ts复用真实临时Rloop marker fixture：保留原decoded阶段、增加header已读/body未读阶段；原实现确定红、候选确定绿，实际selected数量必须非零且符合两场景。
- 原in-eval取消、50次dispatch取消、最后namespace42/同child及原60秒压力预算完整保留；完整内核文件还应覆盖stdout边界、状态poison、安装/写/进程权限、EOF等已有行为。
- header阶段使用同0.5秒的base R计算等待保持mask；原decoded仍保留原Sys.sleep(0.5)。不新增生产测试开关，也不在最终full带观察setup/GC/retry/缩小范围。
- 官方R4.4.3源码证据：https://svn.r-project.org/R/tags/R-4-4-3/src/unix/sys-std.c 中R_SelectEx临时置R_interrupts_suspended=FALSE（164附近），正常返回恢复（179附近）；Sys.sleep经Rsleep/R_checkActivity到该路径。其余官方源URL、SHA及精确行号见本任务review-r-mask-static-receipt.json留据。

## 7. 错误与正确方式

错误：read_request允许header消费后被中断unwind、current_req尚空；outer retry将未读body当下一header。fixture的Sys.sleep还会主动打开中断，造成错误的候选失败判断。

正确：用既有base::suspendInterrupts只包整帧捕获及权威缓存；离开后原handler确认，eval仍可取消。测试保持相同暂停长度与原断言，以不会重开中断的等待方式构造新header边界，并用原实现红/候选绿验证。
