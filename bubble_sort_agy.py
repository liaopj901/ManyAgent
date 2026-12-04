from __future__ import annotations


def bubble_sort(items: list[int]) -> list[int]:
    """Sort a list of integers in ascending order using in-place bubble sort.

    Modifies `items` in place with O(1) auxiliary space and returns the same
    list instance. Tracks the index of the last swap on each pass so already
    sorted tails are skipped and already sorted inputs finish in O(n) time
    (average and worst-case time complexity remain O(n^2)).

    Args:
        items: List of integers to sort in place.

    Returns:
        The same list object sorted in non-decreasing order.
    """
    end = len(items) - 1
    while end > 0:
        last_swap = 0
        for i in range(end):
            if items[i] > items[i + 1]:
                items[i], items[i + 1] = items[i + 1], items[i]
                last_swap = i
        end = last_swap
    return items
