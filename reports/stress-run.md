# 压力集千条与三类错态分离验证

采集口径：真实文件 tests/stress/requests-1000.csv（seed=20261118, count=1000, dirtyRate=0.05, date=2026-11-18），
按主路径 解码 → 归一 → 规则基线判定 → 专册条目 全量跑批；耗时用 performance.now()，内存峰值用 process.memoryUsage() 采样。

## 千条跑批指标

| 指标 | 数值 |
|---|---|
| 输入行数 | 1000 |
| 接受 / 跳过 | 969 / 31 |
| 全批耗时 | 18.0 毫秒（0.02 秒，1000 行） |
| 堆内存峰值 | 15.2 MB |
| RSS 峰值 | 91 MB |
| 编码 / 生僻字恢复行 | gb18030 / 11 |
| 专册条目生成 | 969 条，其中可回查 969 条（100%） |
| needs_human 条数 | 8 |

### 错误分布（脏行按错误码）

| 错误码 | 条数 |
|---|---|
| TIME_REVERSED | 13 |
| OVERLONG_TEXT | 11 |
| ROW_FIELD_MISSING | 7 |

### 判定分布

| 维度 | 分布 |
|---|---|
| 事项类别 | 抢救 164、会诊 154、非诊疗事务 149、无法判定 158、转运 172、物资 172 |
| 紧急度 | 急 359、急危重 329、普通 281 |

## 三类错态分离验证

三者都用真实模块 + 注入的外部故障替身，各自断言「业务状态未被误推进」。

| 错态 | 触发方式 | 观测 | 状态误推进 | 结果 |
|---|---|---|---|---|
| DB 不可达 | 只读视图查询 runner 抛 ECONNREFUSED | DbViewError.code=DB_UNREACHABLE；文件形态仍产出 是；状态表条数 0→0 | 否 | 通过 |
| 模型不可达 | ModelGateway 不可达 → degradeVerdict 规则兜底 | 20 条全 degraded=true、needs_human=true、状态停 open=true；needs_human 占比 100% | 否 | 通过 |
| 写回超时 | fetcher 抛 timeout（同一幂等键再探一次仍超时） | writeback_failed 清单 1 条，错误码 HTTP_TIMEOUT；出站 2 次；业务状态未改 | 否 | 通过 |

结论：千条跑批 1000 行 / 18.0 毫秒，错误分布如上；三类错态 3/3 通过，均未推进业务状态。
