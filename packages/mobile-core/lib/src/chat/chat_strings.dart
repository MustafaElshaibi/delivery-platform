import 'package:material_ui/material_ui.dart';

import '../networking/api_failure.dart';

/// Which side of the conversation this app is.
enum ChatSide { customer, courier }

/// Text of the messages between customer and courier, Arabic first.
class ChatStrings {
  const ChatStrings._(this._en);

  factory ChatStrings.forLocale(Locale locale) =>
      ChatStrings._(locale.languageCode == 'en');

  static ChatStrings of(BuildContext context) =>
      ChatStrings.forLocale(Localizations.localeOf(context));

  final bool _en;
  String _t(String ar, String en) => _en ? en : ar;

  String get message => _t('رسالة', 'Message');
  String get call => _t('اتصال', 'Call');
  String get retry => _t('أعد المحاولة', 'Try again');
  String get write => _t('اكتب رسالة', 'Write a message');
  String get send => _t('إرسال', 'Send');
  String get you => _t('أنت', 'You');
  String get seen => _t('قُرئت', 'Seen');
  String get sent => _t('أُرسلت', 'Sent');

  /// Said before anyone writes: support reads a conversation only for a problem (D-172).
  String get supportCanRead => _t(
    'يمكن للدعم قراءة هذه الرسائل عند وجود مشكلة.',
    'Support can read these messages if there is a problem.',
  );
  String get closed => _t(
    'انتهت هذه المحادثة. تواصل مع الدعم إن احتجت إلى مساعدة.',
    'This conversation has ended. Contact support if you need help.',
  );

  /// The other person.
  String other(ChatSide me) => switch (me) {
    ChatSide.customer => _t('المندوب', 'Courier'),
    ChatSide.courier => _t('العميل', 'Customer'),
  };

  String empty(ChatSide me) => switch (me) {
    ChatSide.customer => _t(
      'اكتب للمندوب ما يساعده على الوصول إليك.',
      'Write what helps the courier find you.',
    ),
    ChatSide.courier => _t(
      'اكتب للعميل إن احتجت إلى شيء. توقف أولًا إن كنت تقود.',
      'Write to the customer if you need something. Stop first if you are riding.',
    ),
  };

  /// Short messages that fill the box; the person still presses send.
  List<String> ready(ChatSide me) => switch (me) {
    ChatSide.customer => [
      _t('أنا في الانتظار', 'I am waiting for you'),
      _t('سأنزل إليك', 'I am coming down'),
      _t('اتصل بي عند الوصول', 'Call me when you arrive'),
    ],
    ChatSide.courier => [
      _t('أنا في الطريق إليك', 'I am on my way'),
      _t('وصلت، أنا في الخارج', 'I am outside'),
      _t('أين الباب؟', 'Where is the door?'),
    ],
  };

  String unread(int n) => _t('رسائل جديدة: $n', 'New messages: $n');

  /// What to tell the person about a failed call; never the server's English message.
  String failure(Object error) => switch (toApiFailure(error)) {
    ServerRejection(:final code) => switch (code) {
      'DELIVERY_CHAT_CLOSED' || 'DELIVERY_NOT_FOUND' => closed,
      'DELIVERY_MESSAGES_HOURLY_LIMIT' || 'RATE_LIMITED' => _t(
        'أرسلت رسائل كثيرة. حاول لاحقًا.',
        'You sent many messages. Try again later.',
      ),
      _ => _generic,
    },
    NetworkUnavailable() => _t(
      'لا يوجد اتصال بالإنترنت. لم تُرسل الرسالة أو لم تُحدّث المحادثة.',
      'No internet. The message was not sent or the conversation is not up to date.',
    ),
    _ => _generic,
  };

  String get _generic =>
      _t('حدث خطأ. حاول مرة أخرى.', 'Something went wrong. Try again.');
}
