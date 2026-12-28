import 'package:flutter/material.dart';

import '../../../app/design_tokens.dart';
import '../../../data/repositories/device_repository.dart';
import '../../core/widgets.dart';
import '../../reduced_motion.dart';
import 'device_list_view_model.dart';

/// 设备列表页（A-05 五层 MVVM 的 View 层：StatelessWidget，只渲染不可变
/// State、经事件入口回传事件，严格单向数据流）。
/// 数据源是 Drift 流（经 ViewModel），网络只写库，绝不直喂 UI。
/// [onOpenDevice]：点设备行打开远程会话（第 2 轮 #2：main.dart 传入，
/// 在设备槽 WebView 里加载 `#session/<nodeId>`）；不传时行不可点。
class DeviceListScreen extends StatelessWidget {
  const DeviceListScreen({
    super.key,
    required this.viewModel,
    this.onOpenDevice,
  });

  final DeviceListViewModel viewModel;
  final void Function(DeviceInfo device)? onOpenDevice;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: viewModel,
      builder: (context, _) {
        if (viewModel.loading) {
          return const Center(child: QfLoadingIndicator());
        }
        if (viewModel.error != null) {
          return QfErrorView(
            message: viewModel.error!,
            onRetry: () => viewModel.refresh(),
            retrying: viewModel.refreshing,
          );
        }
        final devices = viewModel.devices;
        final seen = <String>{};
        final repeated = {
          for (final d in devices) if (!seen.add(d.name)) d.name,
        };
        // F-08：部分解析失败时明示未更新——列表（含空态）可能不是
        // 最新状态，不许静默冒充全量刷新成功。
        // 提示与内容共用滚动范围。短屏大字时，多行提示也不会占掉
        // 整个视口；空态的操作、旧设备行和下拉刷新都仍然可达。
        // 空列表且结果不完整时，把唯一的“立即同步”放在横幅这一屏内；
        // 空态不再重复渲染同一个按钮，避免 find.text 命中两个控件、点不准。
        final shortViewportRetry =
            viewModel.incomplete && !viewModel.refreshing && devices.isEmpty;
        return RefreshIndicator(
          onRefresh: () => viewModel.refresh(),
          child: CustomScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            slivers: [
              if (viewModel.incomplete)
                SliverToBoxAdapter(
                  // 横幅与重试入口放在同一个 box 内、并作为第一个 sliver：
                  // 320×120、200% 字号时下方空态整块在视口外会被 onstage
                  // 剪枝，find/ensureVisible 拿不到；按钮必须留在本屏这一块。
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const QfOfflineBanner(
                        message: '部分设备信息未更新，显示的可能不是最新状态，请下拉刷新重试',
                      ),
                      if (shortViewportRetry)
                        Padding(
                          padding: const EdgeInsets.only(
                              top: QfSpacing.xs, bottom: QfSpacing.xs),
                          child: QfOutlinedButton(
                            label: '立即同步',
                            onPressed: () => viewModel.refresh(),
                          ),
                        ),
                    ],
                  ),
                )
              else if (!viewModel.refreshing &&
                  devices.any((d) => !viewModel.hasCurrentStatus(d)))
                const SliverToBoxAdapter(
                  child: QfOfflineBanner(message: '部分设备状态待核实，请下拉刷新。'),
                ),
              if (viewModel.pendingCount > 0)
                SliverToBoxAdapter(
                  child: QfOfflineBanner(message: '有 ${viewModel.pendingCount} 条改动待同步'),
                ),
              if (viewModel.refreshing)
                const SliverToBoxAdapter(
                  child: QfLoadingBar(minHeight: 2),
                ),
              if (devices.isEmpty)
                // 短屏大字（320×120、200%）时 hasScrollBody:false 的
                // SliverFillRemaining 只给剩余高度，空态里的“立即同步”
                // 会被压在视口外且拿不到自身高度；改成按内容高度布局的
                // SliverToBoxAdapter，空态与按钮始终可滚动到。
                SliverToBoxAdapter(
                  child: QfEmptyState(
                    title: viewModel.refreshing
                        ? '正在同步设备'
                        : viewModel.incomplete ? '设备列表尚未确认' : '暂无设备',
                    hint: viewModel.refreshing
                        ? '同步完成后会更新设备列表。'
                        : viewModel.incomplete
                            ? '本次未能获取完整结果，可重新同步。'
                            : '登录后，你的设备会出现在这里。',
                    action: shortViewportRetry
                        ? null
                        : QfOutlinedButton(
                            label: viewModel.refreshing ? '正在同步…' : '立即同步',
                            onPressed: viewModel.refreshing
                                ? null
                                : () => viewModel.refresh(),
                          ),
                  ),
                )
              else
                SliverList.builder(
                  itemCount: devices.length,
                  itemBuilder: (context, i) => _DeviceRow(
                    device: devices[i],
                    disambiguate: repeated.contains(devices[i].name),
                    viewModel: viewModel,
                    onOpenDevice: onOpenDevice,
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _DeviceRow extends StatelessWidget {
  const _DeviceRow({
    required this.device,
    required this.disambiguate,
    required this.viewModel,
    this.onOpenDevice,
  });

  final DeviceInfo device;
  final bool disambiguate;
  final DeviceListViewModel viewModel;
  final void Function(DeviceInfo device)? onOpenDevice;

  @override
  Widget build(BuildContext context) {
    final current = viewModel.hasCurrentStatus(device);
    final canTap = current && device.online && onOpenDevice != null;
    final status = QfStatusPill(
      status: !current
          ? QfStatus.warning
          : device.online ? QfStatus.online : QfStatus.offline,
      label: !current ? '待核实' : device.online ? '在线' : '离线',
    );
    final details = [
      if (device.groupName.isNotEmpty) device.groupName,
      if (device.os.isNotEmpty) device.os,
    ].join(' · ');
    final body = MediaQuery.textScalerOf(context).scale(QfTextSize.body);
    return LayoutBuilder(builder: (context, bounds) {
      // 至少为名称保留一行正文空间；窄窗/大字将状态移到整行信息下。
      final stack = bounds.maxWidth < body * 20 + QfSpacing.xxl;
      return ListTile(
        title: Text(device.name),
        subtitle: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (details.isNotEmpty) Text(details),
            if (disambiguate || details.isEmpty) Text('标识：${device.nodeId}'),
            if (stack) ...[
              const SizedBox(height: QfSpacing.xs),
              Align(alignment: AlignmentDirectional.centerStart, child: status),
            ],
          ],
        ),
        trailing: stack ? null : status,
        onTap: canTap ? () {
          if (viewModel.canOpen(device)) onOpenDevice!(device);
        } : null,
      );
    });
  }
}
